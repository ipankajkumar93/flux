/* Runs in a lab VM: creates the simulated radios (mac80211_hwsim) and carries their frames to air-server.
 *   air-agent <server-ip> <radio-address>...
 * Start it in the network namespace that reaches the server. The radios are made in the namespace of pid 1,
 * so the router sees normal Wi-Fi radios and no trace of the lab's own network. */
#define _GNU_SOURCE
#include "air.h"
#include <fcntl.h>
#include <linux/genetlink.h>
#include <linux/netlink.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sched.h>

/* From the kernel's mac80211_hwsim.h (stable user-space interface). */
enum { CMD_REGISTER = 1, CMD_FRAME, CMD_TX_INFO, CMD_NEW_RADIO };
enum { A_RECEIVER = 1, A_TRANSMITTER, A_FRAME, A_FLAGS, A_RX_RATE, A_SIGNAL, A_TX_INFO, A_COOKIE, A_NO_VIF = 18, A_FREQ, A_PERM_ADDR = 22, A_MAX = 32 };
enum { STAT_ACK = 1 << 2, CTL_NO_ACK = 1 << 1 };

static int nl, sock, family;
static uint32_t seq;

struct msg { struct nlmsghdr h; struct genlmsghdr g; uint8_t d[AIR_MAX]; };

static void attr(struct msg *m, uint16_t type, const void *data, uint16_t len) {
  struct nlattr *a = (void *)((uint8_t *)m + NLMSG_ALIGN(m->h.nlmsg_len));
  a->nla_type = type;
  a->nla_len = (uint16_t)(NLA_HDRLEN + len);
  if (len) memcpy((uint8_t *)a + NLA_HDRLEN, data, len);
  m->h.nlmsg_len = NLMSG_ALIGN(m->h.nlmsg_len) + NLA_ALIGN(a->nla_len);
}
static void attr32(struct msg *m, uint16_t type, uint32_t v) { attr(m, type, &v, 4); }

static struct msg *start(uint16_t fam, uint8_t cmd, uint16_t flags) {
  static struct msg m;
  memset(&m, 0, sizeof m.h + sizeof m.g);
  m.h.nlmsg_len = NLMSG_LENGTH(GENL_HDRLEN);
  m.h.nlmsg_type = fam;
  m.h.nlmsg_flags = (uint16_t)(NLM_F_REQUEST | flags);
  m.h.nlmsg_seq = ++seq;
  m.g.cmd = cmd;
  m.g.version = 1;
  return &m;
}
static void post(struct msg *m) {
  struct sockaddr_nl to = { .nl_family = AF_NETLINK };
  if (sendto(nl, m, m->h.nlmsg_len, 0, (void *)&to, sizeof to) < 0) perror("netlink send");
}
static void parse(struct msg *m, struct nlattr **a) {
  memset(a, 0, sizeof(*a) * (A_MAX + 1));
  int left = (int)m->h.nlmsg_len - (int)NLMSG_LENGTH(GENL_HDRLEN);
  for (struct nlattr *n = (void *)m->d; left >= NLA_HDRLEN && n->nla_len >= NLA_HDRLEN && n->nla_len <= left;) {
    int t = n->nla_type & NLA_TYPE_MASK, step = NLA_ALIGN(n->nla_len);
    if (t <= A_MAX) a[t] = n;
    left -= step;
    n = (void *)((uint8_t *)n + step);
  }
}
#define DATA(a) ((void *)((uint8_t *)(a) + NLA_HDRLEN))

/* Sends a request and returns the kernel's error code (0 = done). */
static int ask(struct msg *m, struct msg *reply) {
  uint32_t want = m->h.nlmsg_seq;
  post(m);
  for (;;) {
    ssize_t n = recv(nl, reply, sizeof *reply, 0);
    if (n < 0) return errno;
    if (reply->h.nlmsg_seq != want) continue;
    if (reply->h.nlmsg_type == NLMSG_ERROR) return -((struct nlmsgerr *)NLMSG_DATA(&reply->h))->error;
    return 0;
  }
}
static void die(const char *what, int err) { fprintf(stderr, "air-agent: %s: %s\n", what, strerror(err)); exit(1); }

/* Frames whose result is still on its way. The kernel's cookie and rates stay here in its own byte order. */
static struct { uint8_t cookie[8], rates[8]; uint32_t id, flags; } wait_[1024];
static uint32_t next_id;

static void from_kernel(void) {
  struct msg m;
  struct nlattr *a[A_MAX + 1];
  ssize_t n = recv(nl, &m, sizeof m, 0);
  if (n < (ssize_t)NLMSG_LENGTH(GENL_HDRLEN) || m.h.nlmsg_type != family || m.g.cmd != CMD_FRAME) return;
  parse(&m, a);
  if (!a[A_TRANSMITTER] || !a[A_FRAME] || !a[A_COOKIE] || !a[A_TX_INFO] || !a[A_FLAGS]) return;
  uint32_t id = ++next_id, i = id % 1024, freq = 0;
  wait_[i].id = id;
  memcpy(&wait_[i].flags, DATA(a[A_FLAGS]), 4);
  memcpy(wait_[i].cookie, DATA(a[A_COOKIE]), 8);
  memcpy(wait_[i].rates, DATA(a[A_TX_INFO]), 8);
  if (a[A_FREQ]) memcpy(&freq, DATA(a[A_FREQ]), 4);
  uint8_t h[14];
  memcpy(h, DATA(a[A_TRANSMITTER]), 6);
  put32(h + 6, id);
  put32(h + 10, freq);
  if (air_send(sock, AIR_TX, h, sizeof h, DATA(a[A_FRAME]), a[A_FRAME]->nla_len - NLA_HDRLEN)) die("the air is gone", EPIPE);
}

static void from_air(const uint8_t *p, size_t len) {
  if (p[0] == AIR_DONE && len >= 13) {
    uint32_t id = get32(p + 7), i = id % 1024;
    if (wait_[i].id != id) return;
    int32_t dbm = (int8_t)p[12];
    int8_t *r = (int8_t *)wait_[i].rates; /* four pairs: rate index, tries */
    if (r[1] < 1) r[1] = 1;
    for (int k = 2; k < 8; k += 2) if (p[11]) r[k] = -1, r[k + 1] = 0;
    struct msg *m = start((uint16_t)family, CMD_TX_INFO, 0);
    attr(m, A_TRANSMITTER, p + 1, 6);
    attr32(m, A_FLAGS, wait_[i].flags | (p[11] ? STAT_ACK : 0));
    attr(m, A_SIGNAL, &dbm, 4);
    attr(m, A_TX_INFO, wait_[i].rates, 8);
    attr(m, A_COOKIE, wait_[i].cookie, 8);
    post(m);
  } else if (p[0] == AIR_RX && len > 12) {
    int32_t dbm = (int8_t)p[11];
    struct msg *m = start((uint16_t)family, CMD_FRAME, 0);
    attr(m, A_RECEIVER, p + 1, 6);
    attr(m, A_FRAME, p + 12, (uint16_t)(len - 12));
    attr32(m, A_RX_RATE, 0);
    attr(m, A_SIGNAL, &dbm, 4);
    attr32(m, A_FREQ, get32(p + 7));
    post(m);
  }
}

int main(int argc, char **argv) {
  if (argc < 3) return fprintf(stderr, "usage: air-agent <server-ip> <radio-address>...\n"), 2;
  int home = open("/proc/self/ns/net", O_RDONLY), router = open("/proc/1/ns/net", O_RDONLY), one = 1, big = 4 << 20;
  if (router >= 0 && setns(router, CLONE_NEWNET)) die("network namespace", errno);
  nl = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_GENERIC);
  struct sockaddr_nl me = { .nl_family = AF_NETLINK };
  if (nl < 0 || bind(nl, (void *)&me, sizeof me)) die("netlink", errno);
  setsockopt(nl, SOL_SOCKET, SO_RCVBUFFORCE, &big, sizeof big);
  if (home >= 0 && setns(home, CLONE_NEWNET)) die("network namespace", errno);

  struct msg r;
  struct nlattr *a[A_MAX + 1];
  struct msg *m;
  int err;
  for (int i = 0;; i++) { /* started early in the boot: the driver is loaded a moment later */
    m = start(GENL_ID_CTRL, CTRL_CMD_GETFAMILY, 0);
    attr(m, CTRL_ATTR_FAMILY_NAME, "MAC80211_HWSIM", 15);
    if (!(err = ask(m, &r))) break;
    if (i > 600) die("mac80211_hwsim is not loaded", err);
    usleep(100000);
  }
  parse(&r, a);
  family = *(uint16_t *)DATA(a[CTRL_ATTR_FAMILY_ID]);

  uint8_t radios[8 * 6];
  int count = 0;
  for (int i = 2; i < argc && count < 8; i++, count++) {
    if (parse_mac(argv[i], radios + count * 6)) die(argv[i], EINVAL);
    m = start((uint16_t)family, CMD_NEW_RADIO, NLM_F_ACK);
    attr(m, A_PERM_ADDR, radios + count * 6, 6);
    attr(m, A_NO_VIF, NULL, 0);
    /* The kernel answers with the new radio's number, which arrives as a (positive) "error". */
    if ((err = ask(m, &r)) > 0) die("new radio", err);
  }
  if ((err = ask(m = start((uint16_t)family, CMD_REGISTER, NLM_F_ACK), &r)) > 0) die("register", err);

  sock = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(AIR_PORT) };
  if (inet_pton(AF_INET, argv[1], &to.sin_addr) != 1) die(argv[1], EINVAL);
  for (int i = 0; connect(sock, (void *)&to, sizeof to); i++) { if (i > 60) die("connect", errno); sleep(1); }
  setsockopt(sock, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
  air_send(sock, AIR_HELLO, radios, (size_t)count * 6, NULL, 0);
  fprintf(stderr, "air-agent: %d radios on the air\n", count);

  static uint8_t in[1 << 16];
  size_t have = 0;
  struct pollfd f[2] = { { nl, POLLIN, 0 }, { sock, POLLIN, 0 } };
  for (;;) {
    if (poll(f, 2, -1) < 0) continue;
    if (f[0].revents) from_kernel();
    if (!f[1].revents) continue;
    ssize_t n = recv(sock, in + have, sizeof in - have, 0);
    if (n <= 0) die("the air is gone", errno);
    have += (size_t)n;
    size_t off = 0;
    while (have - off >= 5 && have - off >= 4 + get32(in + off)) {
      from_air(in + off + 4, get32(in + off));
      off += 4 + get32(in + off);
    }
    memmove(in, in + off, have -= off);
  }
}
