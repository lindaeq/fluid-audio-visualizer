#version 300 es
precision highp float;

out vec4 fragColor;

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_bass;
uniform float u_mid;
uniform float u_treble;
uniform float u_shockwave;
uniform float u_viscosity;
uniform vec4 u_blobs[8];   // xyz position, w radius
uniform vec3 u_camera;     // yaw, pitch, distance

// colour theme: shadow, main, highlight, complement
uniform vec3 u_palette[4];
uniform float u_tint;      // 0 = clear glass, 1 = a colour dot is selected
uniform float u_ascii;
uniform float u_is2d;      // 0 = 3d, 1 = 2d
uniform vec2 u_cell;       // ascii cell size in device pixels
uniform sampler2D u_glyphs;
uniform float u_glyphCount;

const vec3 BG = vec3(0.122);
const float FLOOR_Y = -1.15;
const float BOUND = 2.0;   // every blob stays inside this sphere

// cubic smooth union: no visible seam where drops merge
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * h * k / 6.0;
}

float map(vec3 p) {
  float k = 0.2 + u_viscosity * 1.1 + u_mid * 0.08;
  float swell = 1.0 + u_bass * 0.22 + u_shockwave * 0.05;
  float d = 100.0;
  for (int i = 0; i < 8; i++) {
    d = smin(d, length(p - u_blobs[i].xyz) - u_blobs[i].w * swell, k);
  }
  return d;
}

vec3 normalAt(vec3 p) {
  vec2 e = vec2(1.0, -1.0) * 0.003;
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) +
                   e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}

// returns hit distance or -1; nearest = closest the ray came to the liquid
float trace(vec3 ro, vec3 rd, out float nearest) {
  nearest = 10.0;
  float b = dot(ro, rd);
  float h = b * b - dot(ro, ro) + BOUND * BOUND;
  if (h < 0.0) return -1.0;
  float t = max(-b - sqrt(h), 0.0);
  float end = -b + sqrt(h);
  for (int i = 0; i < 72; i++) {
    float d = map(ro + rd * t);
    nearest = min(nearest, d);
    if (d < 0.0015) return t;
    t += d;
    if (t > end) break;
  }
  return -1.0;
}

// studio softboxes that slowly circle the scene
vec3 studio(vec3 rd) {
  float s = sin(u_time * 0.25), c = cos(u_time * 0.25);
  vec3 r = vec3(c * rd.x - s * rd.z, rd.y, s * rd.x + c * rd.z);
  float top = smoothstep(0.35, 1.0, r.y);
  float strip = smoothstep(0.82, 0.99, dot(r, normalize(vec3(-0.8, 0.35, 0.5))));
  float back = smoothstep(0.75, 0.99, dot(r, normalize(vec3(0.7, -0.1, -0.7))));
  float bands = pow(max(0.5 + 0.5 * sin(r.y * 9.0 + r.x * 4.0 + u_time * 0.6), 0.0001), 6.0);
  return vec3(0.12 + 0.18 * (r.y * 0.5 + 0.5) + 0.12 * bands)
       + vec3(0.55) * top
       + mix(vec3(0.9), u_palette[1], u_tint) * strip * (0.9 + u_treble)
       + mix(vec3(0.45, 0.55, 0.7), u_palette[3], u_tint) * back * (0.6 + u_bass);
}

// shared 3d floor math for both glass and ascii modes
bool sampleFloor(vec3 ro, vec3 rd, out float line, out float fade, out float shadow) {
  line = 0.0;
  fade = 0.0;
  shadow = 0.0;
  if (rd.y > -0.02) return false;
  float t = (FLOOR_Y - ro.y) / rd.y;
  if (t < 0.0) return false;
  vec3 p = ro + rd * t;
  vec2 q = p.xz * 2.5;
  vec2 g = abs(fract(q - 0.5) - 0.5) / max(t * 2.5 / min(u_resolution.x, u_resolution.y), 0.0001);
  line = 1.0 - min(min(g.x, g.y), 1.0);
  fade = exp(-dot(p.xz, p.xz) * 0.11);

  for (int i = 0; i < 8; i++) {
    vec2 off = p.xz - u_blobs[i].xz;
    float height = max(u_blobs[i].y - FLOOR_Y, 0.05);
    shadow += exp(-dot(off, off) * 9.0 / height) * u_blobs[i].w;
  }
  shadow = min(shadow, 0.55);
  return true;
}

// the 3d plane: a faint grid with soft shadows under the drops
vec3 backdrop(vec3 ro, vec3 rd) {
  float line, fade, shadow;
  if (!sampleFloor(ro, rd, line, fade, shadow)) return BG;
  vec3 col = BG + line * fade * mix(vec3(0.11), u_palette[1] * 0.2, u_tint);
  return col * (1.0 - shadow);
}

// what a ray sees after leaving the glass
float seen(vec3 p, vec3 rd, int channel) {
  vec3 floorCol = backdrop(p, rd);
  vec3 env = studio(rd);
  return mix(env, floorCol, smoothstep(0.02, 0.25, -rd.y))[channel];
}

vec3 glass(vec3 ro, vec3 rd) {
  float nearest;
  float t = trace(ro, rd, nearest);
  vec3 behind = backdrop(ro, rd);
  vec3 glowCol = mix(vec3(0.6), u_palette[1], u_tint);
  behind += glowCol * exp(-max(nearest, 0.0) * 12.0) * u_bass * 0.09;
  if (t < 0.0) return behind;

  vec3 p = ro + rd * t;
  vec3 n = normalAt(p);

  // bend into the glass, walk to the far side, bend out again
  vec3 inside = refract(rd, n, 1.0 / 1.33);
  float depth = 0.01;
  for (int i = 0; i < 40; i++) {
    float d = -map(p + inside * depth);
    if (d < 0.002) break;
    depth += max(d, 0.012);
  }
  vec3 exit = p + inside * depth;
  vec3 m = -normalAt(exit);

  vec3 through;
  for (int c = 0; c < 3; c++) {
    // each colour bends slightly differently
    vec3 out_ = refract(inside, m, 1.32 + 0.012 * float(c));
    if (dot(out_, out_) == 0.0) out_ = reflect(inside, m);
    through[c] = seen(exit, out_, c);
  }
  vec3 absorb = mix(vec3(0.12), (1.0 - u_palette[1]) * 0.75, u_tint);
  through *= exp(-absorb * depth);

  float ndotv = max(1.0 - max(dot(n, -rd), 0.0), 0.0001);
  float fresnel = 0.03 + 0.97 * pow(ndotv, 4.0);
  through = through / (1.0 + through * 0.7) * 1.25; // soften blown-out patches
  vec3 col = mix(through, studio(reflect(rd, n)), fresnel);

  vec3 l = normalize(vec3(-0.5 + 0.3 * sin(u_time * 0.7), 0.8, 0.6));
  col += pow(max(dot(reflect(rd, n), l), 0.0001), 90.0) * 0.8;
  col += mix(vec3(0.7, 0.75, 0.8), u_palette[2], u_tint) * pow(ndotv, 2.5) * 0.22;
  return col;
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 ascii(vec3 ro, vec3 rd, vec2 cell, vec2 local) {
  float nearest;
  float t = trace(ro, rd, nearest);
  float seed = hash(cell);

  // sparse spray of characters around the drops, wider on bass
  float spray = exp(-max(nearest, 0.0) * (14.0 - u_bass * 8.0));
  bool isSpray = t < 0.0 && spray >= 0.12 && seed <= spray * 0.7;

  // draw the 3d grid and drop shadows behind empty cells
  if (t < 0.0 && !isSpray) {
    float line, fade, shadow;
    if (!sampleFloor(ro, rd, line, fade, shadow)) return BG;
    float gridMask = step(0.18, line) * fade;
    float floorVal = max(gridMask * 0.34, shadow * fade * 0.22);
    if (floorVal < 0.04) return BG;
    float idx = floor(clamp(floorVal, 0.08, 0.45) * (u_glyphCount - 1.0) + 0.5);
    float gInk = texture(u_glyphs, vec2((idx + local.x) / u_glyphCount, 1.0 - local.y)).r;
    vec3 gridCol = mix(u_palette[0], u_palette[1], gridMask * 0.45);
    vec3 baseCol = BG * (1.0 - shadow * 0.65);
    return mix(baseCol, gridCol * (0.45 + gridMask * 0.45), gInk * fade);
  }

  float density = spray * 0.3;
  float flow = 0.0;
  if (t >= 0.0) {
    vec3 p = ro + rd * t;
    vec3 n = normalAt(p);
    float light = max(dot(n, normalize(vec3(-0.5, 0.7, 0.6))), 0.0);
    float rim = pow(max(1.0 - max(dot(n, -rd), 0.0), 0.0001), 2.0);
    flow = sin(p.x * 7.0 + sin(p.y * 5.0 + u_time * 1.3) * 2.0 - u_time * 2.0)
         * sin(p.y * 8.0 + sin(p.z * 6.0 - u_time) * 2.0 + u_time * 1.6);
    density = 0.15 + light * 0.55 + rim * 0.35 + flow * 0.25;
  }

  float tick = floor(u_time * (6.0 + seed * 10.0));
  density += (hash(cell + tick) - 0.5) * (0.08 + u_treble * 0.7);
  density = clamp(density + u_shockwave * 0.12, 0.08, 1.0);

  float index = floor(density * (u_glyphCount - 1.0) + 0.5);
  float ink = texture(u_glyphs, vec2((index + local.x) / u_glyphCount, 1.0 - local.y)).r;

  vec3 col = mix(u_palette[0], u_palette[1], smoothstep(0.1, 0.6, density));
  col = mix(col, u_palette[2], smoothstep(0.65, 1.0, density));
  col = mix(col, u_palette[3], smoothstep(0.35, 0.95, flow) * 0.85);
  if (t < 0.0) col *= 0.75;

  return mix(BG, col, ink);
}

// 2d sdf using the same animated drops
float map2d(vec2 p) {
  float k = 0.18 + u_viscosity * 0.75 + u_mid * 0.08;
  float swell = 1.0 + u_bass * 0.22 + u_shockwave * 0.05;
  float d = 100.0;
  for (int i = 0; i < 8; i++) {
    d = smin(d, length(p - u_blobs[i].xy) - u_blobs[i].w * swell, k);
  }
  return d;
}

vec3 glass2d(vec2 p) {
  float r = length(p);
  p += normalize(p + 0.0001) * sin(r * 14.0 - u_time * 7.0) * 0.025 * u_shockwave;

  float d = map2d(p);
  vec2 e = vec2(0.004, 0.0);
  vec3 n = normalize(vec3(
    map2d(p + e.xy) - map2d(p - e.xy),
    map2d(p + e.yx) - map2d(p - e.yx),
    0.09
  ));

  vec3 rd = vec3(0.0, 0.0, -1.0);
  float ndotv = max(1.0 - max(dot(n, -rd), 0.0), 0.0001);
  float fresnel = 0.05 + 0.95 * pow(ndotv, 3.5);
  vec3 l = normalize(vec3(-0.5 + 0.3 * sin(u_time * 0.7), 0.8, 0.8));
  float spec = pow(max(dot(reflect(rd, n), l), 0.0001), 64.0);

  vec3 tintCol = mix(vec3(0.62, 0.66, 0.72), u_palette[1], u_tint);
  vec3 rimCol = mix(vec3(0.75, 0.8, 0.86), u_palette[2], u_tint);
  vec3 env = studio(reflect(rd, n));
  vec3 liquid = mix(tintCol * (0.28 + 0.45 * max(dot(n, l), 0.0)), env, fresnel)
              + spec * 0.85
              + rimCol * pow(ndotv, 2.2) * 0.25;

  float mask = 1.0 - smoothstep(-0.008, 0.008, d);
  float glow = exp(-max(d, 0.0) * 6.0) * (0.08 + u_bass * 0.16);
  return mix(BG + tintCol * glow, liquid, mask);
}

vec3 ascii2d(vec2 p, vec2 cell, vec2 local) {
  float d = map2d(p);
  float seed = hash(cell);
  float spray = exp(-max(d, 0.0) * (12.0 - u_bass * 7.0));
  if (d > 0.0 && (spray < 0.12 || seed > spray * 0.7)) return BG;

  float density = spray * 0.3;
  float flow = 0.0;
  if (d <= 0.0) {
    vec2 e = vec2(0.006, 0.0);
    vec3 n = normalize(vec3(
      map2d(p + e.xy) - map2d(p - e.xy),
      map2d(p + e.yx) - map2d(p - e.yx),
      0.1
    ));
    float light = max(dot(n, normalize(vec3(-0.5, 0.7, 0.8))), 0.0);
    float rim = pow(max(1.0 - max(n.z, 0.0), 0.0001), 2.0);
    flow = sin(p.x * 7.0 + sin(p.y * 5.0 + u_time * 1.3) * 2.0 - u_time * 2.0)
         * sin(p.y * 8.0 + u_time * 1.5);
    density = 0.18 + light * 0.55 + rim * 0.32 + flow * 0.22;
  }

  float tick = floor(u_time * (6.0 + seed * 10.0));
  density += (hash(cell + tick) - 0.5) * (0.08 + u_treble * 0.7);
  density = clamp(density + u_shockwave * 0.12, 0.08, 1.0);

  float index = floor(density * (u_glyphCount - 1.0) + 0.5);
  float ink = texture(u_glyphs, vec2((index + local.x) / u_glyphCount, 1.0 - local.y)).r;

  vec3 col = mix(u_palette[0], u_palette[1], smoothstep(0.1, 0.6, density));
  col = mix(col, u_palette[2], smoothstep(0.65, 1.0, density));
  col = mix(col, u_palette[3], smoothstep(0.35, 0.95, flow) * 0.85);
  if (d > 0.0) col *= 0.75;

  return mix(BG, col, ink);
}

void main() {
  vec2 cell = floor(gl_FragCoord.xy / u_cell);
  vec2 local = fract(gl_FragCoord.xy / u_cell);
  vec2 px = u_ascii > 0.5 ? (cell + 0.5) * u_cell : gl_FragCoord.xy;
  vec2 uv = (px * 2.0 - u_resolution) / min(u_resolution.x, u_resolution.y);

  if (u_is2d > 0.5) {
    vec2 p = uv * (u_camera.z * 0.38);
    fragColor = vec4(u_ascii > 0.5 ? ascii2d(p, cell, local) : glass2d(p), 1.0);
    return;
  }

  float yaw = u_camera.x, pitch = u_camera.y;
  vec3 ro = u_camera.z * vec3(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch));
  vec3 fwd = normalize(-ro);
  vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(right, fwd);
  vec3 rd = normalize(uv.x * right + uv.y * up + 2.6 * fwd);

  fragColor = vec4(u_ascii > 0.5 ? ascii(ro, rd, cell, local) : glass(ro, rd), 1.0);
}
