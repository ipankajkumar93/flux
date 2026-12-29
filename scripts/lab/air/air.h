/* The Flux lab's radio air: messages between air-agent (in every VM) and air-server (outside).
 * TCP, every number big-endian, so MIPS, ARM and x86 machines can share one air.
 *
 *   u32 length of what follows | u8 type | body
 *   HELLO  agent->server  6-byte radio address, repeated
 *   TX     agent->server  radio[6] u32 id, u32 MHz, frame      a radio sends a frame
 *   DONE   server->agent  radio[6] u32 id, u8 acked, s8 dBm    how that went (sent for every TX)
 *   RX     server->agent  radio[6] u32 MHz, s8 dBm, frame      a radio hears a frame
 */
#ifndef FLUX_LAB_AIR_H
#define FLUX_LAB_AIR_H
#include <arpa/inet.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

enum { AIR_HELLO = 1, AIR_TX, AIR_DONE, AIR_RX };
enum { AIR_PORT = 8300, AIR_MAX = 4096 };

static inline void put32(uint8_t *p, uint32_t v) { v = htonl(v); memcpy(p, &v, 4); }
static inline uint32_t get32(const uint8_t *p) { uint32_t v; memcpy(&v, p, 4); return ntohl(v); }

static inline int parse_mac(const char *s, uint8_t *m) {
  unsigned v[6];
  if (sscanf(s, "%x:%x:%x:%x:%x:%x", v, v + 1, v + 2, v + 3, v + 4, v + 5) != 6) return -1;
  for (int i = 0; i < 6; i++) m[i] = (uint8_t)v[i];
  return 0;
}

/* Sends one message as a whole. Returns 0, or -1 when the other side is gone. */
static inline int air_send(int fd, uint8_t type, const void *head, size_t hlen, const void *body, size_t blen) {
  uint8_t buf[AIR_MAX + 64];
  if (hlen + blen + 5 > sizeof buf) return 0;
  put32(buf, (uint32_t)(1 + hlen + blen));
  buf[4] = type;
  memcpy(buf + 5, head, hlen);
  if (blen) memcpy(buf + 5 + hlen, body, blen);
  size_t n = 5 + hlen + blen, off = 0;
  while (off < n) {
    ssize_t w = send(fd, buf + off, n - off, MSG_NOSIGNAL);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) return -1;
    off += (size_t)w;
  }
  return 0;
}
#endif
