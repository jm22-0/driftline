// 正交光栅:一层一层地拍树。编成动态库给 bake.py 用。
#include <math.h>
#include <stdlib.h>
#include <string.h>
typedef struct { int w, h; const unsigned char *px; } Tex;
static float lin[256];
static void init(void) { for (int i = 0; i < 256; i++) { float c = i / 255.f; lin[i] = c <= .04045f ? c / 12.92f : powf((c + .055f) / 1.055f, 2.4f); } }

// 每格里有多少叶面积。
void density(long n, const float *pos, const float *lo, const float *hi, int g, float *grid) {
  for (long t = 0; t < n; t++) {
    const float *a = pos + t * 9; float u[3], v[3];
    for (int i = 0; i < 3; i++) { u[i] = a[3 + i] - a[i]; v[i] = a[6 + i] - a[i]; }
    float c0 = u[1] * v[2] - u[2] * v[1], c1 = u[2] * v[0] - u[0] * v[2], c2 = u[0] * v[1] - u[1] * v[0];
    float area = .5f * sqrtf(c0 * c0 + c1 * c1 + c2 * c2); int k[3];
    for (int i = 0; i < 3; i++) { float m = (a[i] + a[3 + i] + a[6 + i]) / 3; k[i] = (int)((m - lo[i]) / (hi[i] - lo[i]) * g); if (k[i] < 0) k[i] = 0; if (k[i] >= g) k[i] = g - 1; }
    grid[(k[1] * g + k[2]) * g + k[0]] += area;
  }
}
// 每格看得见多少天:往上半球各个方向走,沿途的叶子把光一点点挡掉。
void sky(int g, const float *cell, const float *grid, float strength, float *out) {
  float vol = cell[0] * cell[1] * cell[2], step = cell[0]; for (int i = 1; i < 3; i++) if (cell[i] < step) step = cell[i];
  for (int y = 0; y < g; y++) for (int z = 0; z < g; z++) for (int x = 0; x < g; x++) {
    float sum = 0, all = 0;
    for (int d = 0; d < 26; d++) {
      float up = (d + .5f) / 26 * 1.25f - .25f, r = sqrtf(1 - up * up), a = d * 2.39996f, w = up > 0 ? .4f + up : .25f;
      float dx = cosf(a) * r * step / cell[0], dy = up * step / cell[1], dz = sinf(a) * r * step / cell[2], px = x + .5f, py = y + .5f, pz = z + .5f, thick = 0;
      for (;;) { px += dx; py += dy; pz += dz; if (px < 0 || py < 0 || pz < 0 || px >= g || py >= g || pz >= g) break; thick += grid[((int)py * g + (int)pz) * g + (int)px] / vol * step; if (thick * strength > 6) break; }
      sum += w * expf(-thick * strength); all += w;
    }
    out[(y * g + z) * g + x] = sum / all;
  }
}
static float tri(const float *f, int g, float x, float y, float z) {
  x -= .5f; y -= .5f; z -= .5f; int X = floorf(x), Y = floorf(y), Z = floorf(z); float s = 0;
  for (int i = 0; i < 8; i++) { int a = X + (i & 1), b = Y + (i >> 1 & 1), c = Z + (i >> 2); float w = ((i & 1) ? x - X : 1 - x + X) * ((i >> 1 & 1) ? y - Y : 1 - y + Y) * ((i >> 2) ? z - Z : 1 - z + Z);
    a = a < 0 ? 0 : a >= g ? g - 1 : a; b = b < 0 ? 0 : b >= g ? g - 1 : b; c = c < 0 ? 0 : c >= g ? g - 1 : c; s += w * f[(b * g + c) * g + a]; }
  return s;
}
// right/up/out:拍照的三根轴(out 朝镜头)。只收 out 方向落在 [near, far] 里的。buf: rgb 法线xyz 天光 有没有。
void shoot(long n, const float *pos, const float *nrm, const float *uv, const unsigned char *mat, const Tex *tex, const float *axes, const float *box, float near, float far,
           int w, int h, const float *lo, const float *hi, int g, const float *vis, float *buf, float *zbuf) {
  if (lin[255] == 0) init();
  for (int i = 0; i < w * h; i++) zbuf[i] = -1e9f; memset(buf, 0, sizeof(float) * 8 * w * h);
  for (long t = 0; t < n; t++) {
    const float *p = pos + t * 9, *m = nrm + t * 9, *q = uv + t * 6; float s[3][3];
    for (int k = 0; k < 3; k++) { for (int a = 0; a < 3; a++) s[k][a] = p[k * 3] * axes[a * 3] + p[k * 3 + 1] * axes[a * 3 + 1] + p[k * 3 + 2] * axes[a * 3 + 2]; s[k][0] = (s[k][0] - box[0]) / (box[2] - box[0]) * w; s[k][1] = (s[k][1] - box[1]) / (box[3] - box[1]) * h; }
    if ((s[0][2] < near && s[1][2] < near && s[2][2] < near) || (s[0][2] > far && s[1][2] > far && s[2][2] > far)) continue;
    float area = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]); if (fabsf(area) < 1e-9f) continue;
    int x0 = floorf(fminf(s[0][0], fminf(s[1][0], s[2][0]))), x1 = ceilf(fmaxf(s[0][0], fmaxf(s[1][0], s[2][0]))), y0 = floorf(fminf(s[0][1], fminf(s[1][1], s[2][1]))), y1 = ceilf(fmaxf(s[0][1], fmaxf(s[1][1], s[2][1])));
    if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0; if (x1 > w) x1 = w; if (y1 > h) y1 = h;
    const Tex *T = tex + mat[t];
    for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) {
      float X = x + .5f, Y = y + .5f;
      float b1 = ((X - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (Y - s[0][1])) / area, b2 = ((s[1][0] - s[0][0]) * (Y - s[0][1]) - (X - s[0][0]) * (s[1][1] - s[0][1])) / area, b0 = 1 - b1 - b2;
      if (b0 < 0 || b1 < 0 || b2 < 0) continue;
      float z = b0 * s[0][2] + b1 * s[1][2] + b2 * s[2][2]; int o = y * w + x; if (z < near || z > far || z <= zbuf[o]) continue;
      float u = b0 * q[0] + b1 * q[2] + b2 * q[4], v = b0 * q[1] + b1 * q[3] + b2 * q[5]; u -= floorf(u); v -= floorf(v);
      int tx = u * T->w, ty = v * T->h; if (tx >= T->w) tx = T->w - 1; if (ty >= T->h) ty = T->h - 1;
      const unsigned char *c = T->px + 4 * (ty * T->w + tx); if (c[3] < 110) continue;
      zbuf[o] = z; float *b = buf + o * 8, N[3], P[3], l = 0;
      for (int a = 0; a < 3; a++) { N[a] = b0 * m[a] + b1 * m[3 + a] + b2 * m[6 + a]; P[a] = (b0 * p[a] + b1 * p[3 + a] + b2 * p[6 + a] - lo[a]) / (hi[a] - lo[a]) * g; l += N[a] * N[a]; }
      l = l > 0 ? 1 / sqrtf(l) : 0; float face = (N[0] * axes[6] + N[1] * axes[7] + N[2] * axes[8]) < 0 ? -l : l;
      b[0] = lin[c[0]]; b[1] = lin[c[1]]; b[2] = lin[c[2]]; for (int a = 0; a < 3; a++) b[3 + a] = N[a] * face; b[6] = tri(vis, g, P[0], P[1], P[2]); b[7] = 1;
    }
  }
}
