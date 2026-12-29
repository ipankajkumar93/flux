/* The air between the lab's radios: decides who hears whom, how loud, and whether a frame was acknowledged.
 *   air-server <control-socket>
 * Control (one line per connection): "at <radio> <x> <y> [dBm]" sets position in metres and power, "list" prints all radios.
 * Model: indoor path loss (exponent 3), noise floor -95 dBm, frames get lost near the edge. Not modelled: airtime, collisions. */
#define _GNU_SOURCE
#include "air.h"
#include <math.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/un.h>

enum { RADIOS = 64, PEERS = 32, ADDRS = 256 };
static struct radio { uint8_t mac[6]; int fd, dbm; double x, y; uint32_t freq; unsigned long tx, rx, lost; } radio[RADIOS];
static int radios;
static struct { uint8_t mac[6]; int radio; } addr[ADDRS]; /* which radio sends with this address (SSIDs, random MACs) */
static int addrs;
static struct peer { int fd; size_t have; uint8_t in[1 << 16]; } peer[PEERS];

static int find(const uint8_t *mac) {
  for (int i = 0; i < radios; i++) if (!memcmp(radio[i].mac, mac, 6)) return i;
  if (radios == RADIOS) return -1;
  memcpy(radio[radios].mac, mac, 6);
  radio[radios].dbm = 20;
  radio[radios].fd = -1;
  return radios++;
}
static void learn(const uint8_t *mac, int r) {
  for (int i = 0; i < addrs; i++) if (!memcmp(addr[i].mac, mac, 6)) { addr[i].radio = r; return; }
  int i = addrs < ADDRS ? addrs++ : rand() % ADDRS;
  memcpy(addr[i].mac, mac, 6);
  addr[i].radio = r;
}
static int owner(const uint8_t *mac) {
  for (int i = 0; i < addrs; i++) if (!memcmp(addr[i].mac, mac, 6)) return addr[i].radio;
  return -1;
}
static int level(const struct radio *a, const struct radio *b, uint32_t mhz) {
  double d = hypot(a->x - b->x, a->y - b->y);
  if (d < 1) d = 1;
  double v = a->dbm - (20 * log10(mhz ? mhz : 2412) + 30 * log10(d) - 28);
  return v < -120 ? -120 : (int)v;
}
/* Below -92 dBm nothing arrives, above -82 everything; a unicast frame is tried four times. */
static int arrives(int dbm, int tries) {
  double p = (dbm + 92) / 10.0;
  while (tries-- > 0) if (rand() < p * RAND_MAX) return 1;
  return 0;
}
static void hear(struct radio *r, uint32_t mhz, int dbm, const uint8_t *frame, size_t len) {
  uint8_t h[11];
  memcpy(h, r->mac, 6);
  put32(h + 6, mhz);
  h[10] = (uint8_t)(int8_t)dbm;
  if (r->fd >= 0 && !air_send(r->fd, AIR_RX, h, sizeof h, frame, len)) r->rx++;
}
static void sent(int fd, const uint8_t *p, size_t len) {
  int me = find(p);
  const uint8_t *frame = p + 14;
  size_t n = len - 14;
  if (me < 0 || n < 10) return;
  struct radio *a = &radio[me];
  uint32_t mhz = get32(p + 10);
  int acked = 0, back = -50;
  a->tx++;
  a->freq = mhz;
  if (n >= 16) learn(frame + 10, me);
  if (frame[4] & 1) { /* to everybody */
    acked = 1;
    for (int i = 0; i < radios; i++) {
      int dbm = level(a, &radio[i], mhz);
      if (i != me && arrives(dbm, 1)) hear(&radio[i], mhz, dbm, frame, n);
    }
  } else {
    int to = owner(frame + 4);
    if (to >= 0 && to != me && radio[to].freq == mhz) {
      back = level(a, &radio[to], mhz);
      if ((acked = arrives(back, 4))) hear(&radio[to], mhz, back, frame, n);
    }
    if (!acked) a->lost++;
  }
  uint8_t h[12];
  memcpy(h, p, 10);
  h[10] = (uint8_t)acked;
  h[11] = (uint8_t)(int8_t)back;
  air_send(fd, AIR_DONE, h, sizeof h, NULL, 0);
}
static void control(int fd) {
  char line[256] = "", mac[32];
  double x, y;
  int dbm = 20;
  if (read(fd, line, sizeof line - 1) > 0) {
    uint8_t m[6];
    if (sscanf(line, "at %31s %lf %lf %d", mac, &x, &y, &dbm) >= 3 && !parse_mac(mac, m) && find(m) >= 0) {
      struct radio *r = &radio[find(m)];
      r->x = x, r->y = y, r->dbm = dbm;
      dprintf(fd, "ok\n");
    } else if (!strncmp(line, "list", 4)) {
      for (int i = 0; i < radios; i++) {
        uint8_t *k = radio[i].mac;
        dprintf(fd, "%02x:%02x:%02x:%02x:%02x:%02x %s at %.0f,%.0f m %d dBm %u MHz sent %lu lost %lu heard %lu\n", k[0], k[1], k[2], k[3], k[4], k[5],
                radio[i].fd < 0 ? "off" : "on", radio[i].x, radio[i].y, radio[i].dbm, radio[i].freq, radio[i].tx, radio[i].lost, radio[i].rx);
      }
    } else dprintf(fd, "at <radio> <x> <y> [dBm] | list\n");
  }
  close(fd);
}
static void gone(struct peer *p) {
  for (int i = 0; i < radios; i++) if (radio[i].fd == p->fd) radio[i].fd = -1;
  close(p->fd);
  p->fd = -1;
}
int main(int argc, char **argv) {
  if (argc != 2) return fprintf(stderr, "usage: air-server <control-socket>\n"), 2;
  int one = 1, tcp = socket(AF_INET, SOCK_STREAM, 0), ctl = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_in in = { .sin_family = AF_INET, .sin_port = htons(AIR_PORT) };
  struct sockaddr_un un = { .sun_family = AF_UNIX };
  strncpy(un.sun_path, argv[1], sizeof un.sun_path - 1);
  unlink(argv[1]);
  setsockopt(tcp, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  if (bind(tcp, (void *)&in, sizeof in) || listen(tcp, 16) || bind(ctl, (void *)&un, sizeof un) || listen(ctl, 16)) return perror("air-server"), 1;
  for (int i = 0; i < PEERS; i++) peer[i].fd = -1;
  for (;;) {
    struct pollfd f[PEERS + 2] = { { tcp, POLLIN, 0 }, { ctl, POLLIN, 0 } };
    for (int i = 0; i < PEERS; i++) f[i + 2] = (struct pollfd){ peer[i].fd, POLLIN, 0 };
    if (poll(f, PEERS + 2, -1) < 0) continue;
    if (f[1].revents) control(accept(ctl, NULL, NULL));
    if (f[0].revents) {
      int fd = accept(tcp, NULL, NULL), i = 0;
      setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
      while (i < PEERS && peer[i].fd >= 0) i++;
      if (i == PEERS) close(fd); else peer[i].fd = fd, peer[i].have = 0;
    }
    for (int i = 0; i < PEERS; i++) {
      struct peer *p = &peer[i];
      if (p->fd < 0 || p->fd != f[i + 2].fd || !f[i + 2].revents) continue;
      ssize_t n = recv(p->fd, p->in + p->have, sizeof p->in - p->have, 0);
      if (n <= 0) { gone(p); continue; }
      p->have += (size_t)n;
      size_t off = 0;
      while (p->have - off >= 5) {
        uint32_t len = get32(p->in + off);
        if (len < 1 || len > AIR_MAX) { gone(p); off = p->have = 0; break; }
        if (p->have - off < 4 + len) break;
        uint8_t *b = p->in + off + 4;
        if (b[0] == AIR_HELLO) for (uint32_t k = 1; k + 6 <= len; k += 6) { int r = find(b + k); if (r >= 0) radio[r].fd = p->fd; }
        if (b[0] == AIR_TX && len >= 15) sent(p->fd, b + 1, len - 1);
        off += 4 + len;
      }
      memmove(p->in, p->in + off, p->have -= off);
    }
  }
}
