#version 300 es

/*
★ liquid.frag

glsl fragment shader

- decides what color each pixel should be based on audio uniforms
  * audio uniform is global var in webgl shader that receives real-time sound data from .js on frames
- no polygons; uses sdg and smin, map to define blobs by math measuring distance to 8 spheres (u_blobs[8])

- raymarching (ro, rd) up to 72 steps fwd to find where it hits surface
  - draws shadow and infinite floor grid (sampleFloor) and studio
- glass: refractive glass & dispersion (refract) at different angles, blends in fresnel

- thermalRamp: heatmap mode
    * when active, measures how thick blob/wax is along the ray (depth) to create thermal heatmap color setting

- 3d lava lamp 
  - glassLamp, sdLampBase, sdLavaWax 
    - builds hourglass shape out of sdCappedConeY
    - raymarches molten wax blobs that come out of a bottom part (sdLavaWax)
*/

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
uniform float u_thermal;   // 1 = thickness-based thermal heatmap camera mode
uniform float u_ascii;
uniform float u_lava;      // 0 = basic blobs, 1 = 3d lava lamp
uniform float u_is2d;      // 0 = 3d, 1 = 2d
uniform vec2 u_cell;       // ascii cell size in device pixels
uniform sampler2D u_glyphs;
uniform float u_glyphCount;

const vec3 BG = vec3(0.122);
const float FLOOR_Y = -1.15;
const float BOUND = 2.0;   // every blob stays inside this sphere

// lava lamp dimensions (base rests directly on FLOOR_Y)
const float LAMP_Y0 = -1.15;
const float LAMP_BOUND = 1.48;
const float LAMP_GLASS_BOT = 0.54;
const float LAMP_GLASS_TOP = 1.84;

// cubic smooth union: no visible seam where drops merge
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * h * k / 6.0;
}

float smax(float a, float b, float k) {
  return -smin(-a, -b, k);
}

// ironbow-style thermal camera ramp: 0 = cool/thin edge, 1 = hot/thick core
vec3 thermalRamp(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c0 = vec3(0.08, 0.02, 0.28); // deep indigo
  vec3 c1 = vec3(0.46, 0.05, 0.62); // violet
  vec3 c2 = vec3(0.88, 0.14, 0.36); // crimson-magenta
  vec3 c3 = vec3(1.00, 0.46, 0.04); // orange
  vec3 c4 = vec3(1.00, 0.88, 0.18); // yellow
  vec3 c5 = vec3(1.00, 0.99, 0.88); // white-hot
  if (t < 0.20) return mix(c0, c1, t / 0.20);
  if (t < 0.42) return mix(c1, c2, (t - 0.20) / 0.22);
  if (t < 0.64) return mix(c2, c3, (t - 0.42) / 0.22);
  if (t < 0.84) return mix(c3, c4, (t - 0.64) / 0.20);
  return mix(c4, c5, (t - 0.84) / 0.16);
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

  if (u_lava > 0.5) {
    float r2 = dot(p.xz, p.xz);
    shadow = exp(-r2 * 4.2) * 0.62;
  } else {
    for (int i = 0; i < 8; i++) {
      vec2 off = p.xz - u_blobs[i].xz;
      float height = max(u_blobs[i].y - FLOOR_Y, 0.05);
      shadow += exp(-dot(off, off) * 9.0 / height) * u_blobs[i].w;
    }
    shadow = min(shadow, 0.55);
  }
  return true;
}

// the 3d plane: a faint grid with soft shadows under the drops
vec3 backdrop(vec3 ro, vec3 rd) {
  float line, fade, shadow;
  if (!sampleFloor(ro, rd, line, fade, shadow)) return BG;
  vec3 col = BG + line * fade * mix(vec3(0.11), u_palette[1] * 0.2, u_tint);
  if (u_lava > 0.5) {
    float t = (FLOOR_Y - ro.y) / rd.y;
    vec3 fp = ro + rd * t;
    float spill = exp(-dot(fp.xz, fp.xz) * 1.45) * (0.05 + u_bass * 0.09);
    col += mix(vec3(0.65, 0.68, 0.72), u_palette[1], u_tint) * spill;
  }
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
  vec3 glowCol = mix(mix(vec3(0.6), u_palette[1], u_tint), vec3(0.32, 0.08, 0.58), u_thermal);
  behind += glowCol * exp(-max(nearest, 0.0) * (u_thermal > 0.5 ? 7.5 : 12.0)) * (u_thermal > 0.5 ? (0.14 + u_bass * 0.14) : u_bass * 0.09);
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

  float ndotv = max(1.0 - max(dot(n, -rd), 0.0), 0.0001);
  float fresnel = 0.03 + 0.97 * pow(ndotv, 4.0);
  vec3 l = normalize(vec3(-0.5 + 0.3 * sin(u_time * 0.7), 0.8, 0.6));

  if (u_thermal > 0.5) {
    float heat = clamp(pow(depth / 1.15, 0.78) + u_bass * 0.10 + u_shockwave * 0.08, 0.0, 1.0);
    vec3 col = thermalRamp(heat);
    // subtle 3d sheen so thick blobs still read as dimensional volumes
    col = mix(col, studio(reflect(rd, n)) * 0.6 + thermalRamp(heat * 0.5), fresnel * 0.24);
    col += pow(max(dot(reflect(rd, n), l), 0.0001), 70.0) * 0.32;
    return col;
  }

  vec3 through;
  for (int c = 0; c < 3; c++) {
    // each colour bends slightly differently
    vec3 out_ = refract(inside, m, 1.32 + 0.012 * float(c));
    if (dot(out_, out_) == 0.0) out_ = reflect(inside, m);
    through[c] = seen(exit, out_, c);
  }
  vec3 absorb = mix(vec3(0.12), (1.0 - u_palette[1]) * 0.75, u_tint);
  through *= exp(-absorb * depth);

  through = through / (1.0 + through * 0.7) * 1.25; // soften blown-out patches
  vec3 col = mix(through, studio(reflect(rd, n)), fresnel);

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
  float heat = 0.0;
  if (t >= 0.0) {
    vec3 p = ro + rd * t;
    vec3 n = normalAt(p);
    float light = max(dot(n, normalize(vec3(-0.5, 0.7, 0.6))), 0.0);
    float rim = pow(max(1.0 - max(dot(n, -rd), 0.0), 0.0001), 2.0);
    flow = sin(p.x * 7.0 + sin(p.y * 5.0 + u_time * 1.3) * 2.0 - u_time * 2.0)
         * sin(p.y * 8.0 + sin(p.z * 6.0 - u_time) * 2.0 + u_time * 1.6);
    density = 0.15 + light * 0.55 + rim * 0.35 + flow * 0.25;

    if (u_thermal > 0.5) {
      float depth = 0.015;
      for (int i = 0; i < 28; i++) {
        float d = -map(p + rd * depth);
        if (d < 0.004) break;
        depth += max(d, 0.018);
      }
      heat = clamp(pow(depth / 1.15, 0.78) + u_bass * 0.10 + u_shockwave * 0.08, 0.0, 1.0);
      density = mix(density, 0.14 + heat * 0.86, 0.78);
    }
  }

  float tick = floor(u_time * (6.0 + seed * 10.0));
  density += (hash(cell + tick) - 0.5) * (0.08 + u_treble * 0.7);
  density = clamp(density + u_shockwave * 0.12, 0.08, 1.0);

  float index = floor(density * (u_glyphCount - 1.0) + 0.5);
  float ink = texture(u_glyphs, vec2((index + local.x) / u_glyphCount, 1.0 - local.y)).r;

  vec3 col;
  if (u_thermal > 0.5) {
    col = t >= 0.0 ? thermalRamp(heat) : thermalRamp(0.10 + spray * 0.16);
  } else {
    col = mix(u_palette[0], u_palette[1], smoothstep(0.1, 0.6, density));
    col = mix(col, u_palette[2], smoothstep(0.65, 1.0, density));
    col = mix(col, u_palette[3], smoothstep(0.35, 0.95, flow) * 0.85);
    if (t < 0.0) col *= 0.75;
  }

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
  if (u_thermal > 0.5) {
    float heat = clamp(pow(max(-d, 0.0) / 0.30, 0.78) + u_bass * 0.10 + u_shockwave * 0.08, 0.0, 1.0);
    liquid = thermalRamp(heat) + spec * 0.28;
    tintCol = vec3(0.32, 0.08, 0.58);
  }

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

  vec3 col;
  if (u_thermal > 0.5) {
    float heat = d <= 0.0 ? clamp(pow(-d / 0.30, 0.78) + u_bass * 0.10 + u_shockwave * 0.08, 0.0, 1.0) : 0.10 + spray * 0.16;
    col = thermalRamp(heat);
  } else {
    col = mix(u_palette[0], u_palette[1], smoothstep(0.1, 0.6, density));
    col = mix(col, u_palette[2], smoothstep(0.65, 1.0, density));
    col = mix(col, u_palette[3], smoothstep(0.35, 0.95, flow) * 0.85);
    if (d > 0.0) col *= 0.75;
  }

  return mix(BG, col, ink);
}

// ---------------- 3d lava lamp (procedural revolved cad sdf) ----------------

// exact vertical capped cone with base at y0, height h, radii r1 -> r2
float sdCappedConeY(vec3 p, float y0, float h, float r1, float r2) {
  float py = p.y - (y0 + h * 0.5);
  vec2 q = vec2(length(p.xz), py);
  vec2 k1 = vec2(r2, h * 0.5);
  vec2 k2 = vec2(r2 - r1, h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h * 0.5);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / max(dot(k2, k2), 0.0001), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}

// classic astro-style hourglass base resting on FLOOR_Y
float sdLampBase(vec3 p) {
  float h = p.y - LAMP_Y0;
  vec3 q = vec3(p.x, h, p.z);
  float lower = sdCappedConeY(q, 0.010, 0.29, 0.375, 0.210);
  float upper = sdCappedConeY(q, 0.275, 0.285, 0.210, 0.398);
  return smin(lower, upper, 0.065) - 0.010;
}

// beveled truncated-cone top cap wrapping over the glass neck
float sdLampCap(vec3 p) {
  float h = p.y - LAMP_Y0;
  vec3 q = vec3(p.x, h, p.z);
  return sdCappedConeY(q, 1.80, 0.35, 0.200, 0.138) - 0.012;
}

// smooth outer radius curve of the glass bottle
float lampGlassRadius(float h) {
  float t = clamp((h - LAMP_GLASS_BOT) / (LAMP_GLASS_TOP - LAMP_GLASS_BOT), 0.0, 1.0);
  float linear = mix(0.415, 0.194, smoothstep(0.06, 1.0, t));
  float tuck = smoothstep(0.0, 0.11, t);
  return mix(0.386, linear, tuck) + sin(t * 3.14159265) * 0.022;
}

float sdLampGlass(vec3 p) {
  float h = p.y - LAMP_Y0;
  float prof = (length(p.xz) - lampGlassRadius(h)) * 0.82;
  float cap = max(LAMP_GLASS_BOT - h, h - LAMP_GLASS_TOP);
  return max(prof, cap);
}

// x = distance, y = material id (1 = base, 2 = cap, 3 = glass)
vec2 lampMap(vec3 p) {
  float dBase = sdLampBase(p);
  float dCap = sdLampCap(p);
  float dGlass = sdLampGlass(p);
  vec2 res = vec2(dBase, 1.0);
  if (dCap < res.x) res = vec2(dCap, 2.0);
  if (dGlass < res.x) res = vec2(dGlass, 3.0);
  return res;
}

// internal molten wax field: bottom heated pool + rising blobs, clamped to glass
float sdLavaWax(vec3 p) {
  float h = p.y - LAMP_Y0;
  float k = 0.038 + u_viscosity * 0.125 + u_mid * 0.025;
  float swell = 1.0 + u_bass * 0.16 + u_shockwave * 0.04;

  float ripple = 0.012 * sin(p.x * 13.0 + u_time * 1.4) * cos(p.z * 13.0 - u_time * 1.1);
  float pool = h - (0.63 + u_bass * 0.035 + u_shockwave * 0.02 + ripple);

  float wax = pool;
  for (int i = 0; i < 8; i++) {
    vec3 q = p - u_blobs[i].xyz;
    q.y *= 0.84; // gentle vertical buoyancy stretch
    wax = smin(wax, length(q) - u_blobs[i].w * swell, k);
  }

  float innerR = lampGlassRadius(h) - 0.034;
  float cavity = max((length(p.xz) - innerR) * 0.82, max(0.55 - h, h - 1.80));
  return smax(wax, cavity, 0.020);
}

vec3 normalLamp(vec3 p) {
  vec2 e = vec2(1.0, -1.0) * 0.002;
  return normalize(e.xyy * lampMap(p + e.xyy).x + e.yyx * lampMap(p + e.yyx).x +
                   e.yxy * lampMap(p + e.yxy).x + e.xxx * lampMap(p + e.xxx).x);
}

vec3 normalLampGlass(vec3 p) {
  vec2 e = vec2(1.0, -1.0) * 0.002;
  return normalize(e.xyy * sdLampGlass(p + e.xyy) + e.yyx * sdLampGlass(p + e.yyx) +
                   e.yxy * sdLampGlass(p + e.yxy) + e.xxx * sdLampGlass(p + e.xxx));
}

vec3 normalWax(vec3 p) {
  vec2 e = vec2(1.0, -1.0) * 0.0025;
  return normalize(e.xyy * sdLavaWax(p + e.xyy) + e.yyx * sdLavaWax(p + e.yyx) +
                   e.yxy * sdLavaWax(p + e.yxy) + e.xxx * sdLavaWax(p + e.xxx));
}

// returns hit distance or -1; matId identifies base/cap/glass
float traceLamp(vec3 ro, vec3 rd, out float matId, out float nearestGlass) {
  matId = 0.0;
  nearestGlass = 10.0;
  float b = dot(ro, rd);
  float h = b * b - dot(ro, ro) + LAMP_BOUND * LAMP_BOUND;
  if (h < 0.0) return -1.0;
  float t = max(-b - sqrt(h), 0.0);
  float end = -b + sqrt(h);
  for (int i = 0; i < 88; i++) {
    vec3 p = ro + rd * t;
    vec2 m = lampMap(p);
    nearestGlass = min(nearestGlass, max(sdLampGlass(p), 0.0));
    if (m.x < 0.0012) {
      matId = m.y;
      return t;
    }
    t += m.x;
    if (t > end) break;
  }
  return -1.0;
}

// brushed anodized aluminum shading for the base and cap
vec3 shadeLampMetal(vec3 p, vec3 n, vec3 rd, float matId) {
  float h = p.y - LAMP_Y0;
  float angle = atan(p.z, p.x);
  // fine satin lathe-turned brushed finish
  float brush = 0.985 + 0.015 * sin(h * 520.0 + sin(angle * 3.0) * 0.25);
  float seam = matId < 1.5
    ? smoothstep(0.012, 0.032, h) * (1.0 - 0.22 * smoothstep(0.548, 0.568, h))
    : 0.90 + 0.10 * smoothstep(1.795, 1.835, h);

  vec3 baseTone = mix(vec3(0.42, 0.44, 0.47), vec3(0.26, 0.27, 0.30), u_tint);
  vec3 refl = reflect(rd, n);
  vec3 env = studio(refl);
  float ndotv = max(1.0 - max(dot(n, -rd), 0.0), 0.0001);
  float fresnel = 0.32 + 0.68 * pow(ndotv, 3.2);

  vec3 key = normalize(vec3(-0.55 + 0.25 * sin(u_time * 0.5), 0.72, 0.65));
  float diff = 0.24 + 0.76 * max(dot(n, key), 0.0);
  float spec = pow(max(dot(refl, key), 0.0001), 48.0) * 0.9;
  float sheen = pow(max(dot(refl, normalize(vec3(0.75, 0.25, -0.5))), 0.0001), 20.0) * 0.32;

  vec3 col = mix(baseTone * diff, env * mix(vec3(0.92), baseTone * 2.0, 0.5), fresnel);
  col = col * brush * seam + spec + sheen;

  // contact darkening where the base meets the floor
  if (matId < 1.5) {
    col *= mix(0.62, 1.0, smoothstep(0.0, 0.10, h));
  }

  // delicate lava bounce glow kissing only the inner collar edge and cap rim
  vec3 glowCol = mix(vec3(0.78, 0.82, 0.88), u_palette[1], u_tint);
  float bounce = matId < 1.5
    ? smoothstep(0.47, 0.568, h) * (0.25 + 0.55 * max(n.y, 0.0))
    : smoothstep(1.88, 1.795, h) * (0.25 + 0.55 * max(-n.y, 0.0));
  col += glowCol * bounce * (0.14 + u_bass * 0.18);
  return col;
}

// measure chord thickness through the molten wax along a ray inside the bottle
float waxThickness(vec3 pw, vec3 dir) {
  float d = 0.012;
  for (int i = 0; i < 36; i++) {
    vec3 pi = pw + dir * d;
    float insideDist = -sdLavaWax(pi);
    if (insideDist < 0.002) break;
    d += max(insideDist * 0.9, 0.010);
    if (d > 0.85) break;
  }
  return d;
}

// trace a ray inside the glass bottle looking strictly for molten wax blobs
float traceWaxInside(vec3 p, vec3 dir, out float minWaxDist, out float glowAcc, out vec3 exitP) {
  float dIn = 0.012;
  float waxHit = -1.0;
  minWaxDist = 10.0;
  glowAcc = 0.0;
  exitP = p;
  for (int i = 0; i < 64; i++) {
    vec3 pi = p + dir * dIn;
    float hi = pi.y - LAMP_Y0;
    float rOut = lampGlassRadius(hi);
    if (hi < LAMP_GLASS_BOT - 0.01 || hi > LAMP_GLASS_TOP + 0.01 || length(pi.xz) > rOut + 0.008) {
      exitP = pi;
      break;
    }
    float dw = sdLavaWax(pi);
    minWaxDist = min(minWaxDist, max(dw, 0.0));
    float heatZ = exp(-max(hi - LAMP_GLASS_BOT, 0.0) * 3.0);
    float nearW = exp(-max(dw, 0.0) * 24.0);
    float stepLen = clamp(dw * 0.85, 0.010, 0.042);
    glowAcc += (heatZ * 0.24 + nearW * 0.18) * stepLen;
    if (dw < 0.0018) {
      waxHit = dIn;
      exitP = pi;
      break;
    }
    dIn += stepLen;
    exitP = pi;
    if (dIn > 1.25) break;
  }
  return waxHit;
}

vec3 glassLamp(vec3 ro, vec3 rd, vec2 cell, vec2 local) {
  float matId, nearestGlass;
  float t = traceLamp(ro, rd, matId, nearestGlass);
  vec3 behind = backdrop(ro, rd);
  vec3 glowCol = mix(vec3(0.72, 0.76, 0.82), u_palette[1], u_tint);
  behind += glowCol * exp(-nearestGlass * 13.0) * (0.04 + u_bass * 0.08);
  if (t < 0.0) return behind;

  vec3 p = ro + rd * t;
  vec3 n = normalLamp(p);
  if (matId < 2.5) return shadeLampMetal(p, n, rd, matId);

  // borosilicate glass bottle with refracted internal molten wax
  vec3 inside = refract(rd, n, 1.0 / 1.44);
  if (dot(inside, inside) == 0.0) inside = reflect(rd, n);

  float minWaxDist, glowAcc;
  vec3 exitP;
  float waxHit = -1.0;

  // In ascii mode, keep the lamp shell/glass/grid full-res 3D and only turn the wax blobs into ascii
  vec3 coolWax = mix(vec3(0.46, 0.50, 0.56), u_palette[0], u_tint);
  vec3 mainWax = mix(vec3(0.86, 0.89, 0.94), u_palette[1], u_tint);
  vec3 hotWax = mix(vec3(1.0, 1.0, 1.0), u_palette[2], u_tint);
  vec3 compWax = mix(vec3(0.70, 0.80, 0.90), u_palette[3], u_tint);
  vec3 liquidCol = mix(vec3(0.08, 0.09, 0.10), u_palette[0] * 0.16, u_tint);

  vec3 through;
  if (u_ascii > 0.5) {
    // full-res dark translucent liquid background behind the ascii glyphs
    float dummyMin, dummyGlow;
    vec3 liquidExit = p;
    float dMax = 0.012;
    for (int i = 0; i < 48; i++) {
      vec3 pi = p + inside * dMax;
      float hi = pi.y - LAMP_Y0;
      if (hi < LAMP_GLASS_BOT - 0.01 || hi > LAMP_GLASS_TOP + 0.01 || length(pi.xz) > lampGlassRadius(hi) + 0.008) {
        liquidExit = pi;
        break;
      }
      dMax += 0.032;
      liquidExit = pi;
      if (dMax > 1.2) break;
    }
    vec3 m = -normalLampGlass(liquidExit);
    vec3 bgThrough;
    for (int c = 0; c < 3; c++) {
      vec3 outDir = refract(inside, m, 1.42 + 0.015 * float(c));
      if (dot(outDir, outDir) == 0.0) outDir = reflect(inside, m);
      bgThrough[c] = seen(liquidExit, outDir, c);
    }
    vec3 absorb = mix(vec3(0.55, 0.52, 0.50), (1.0 - u_palette[1]) * 1.55 + 0.48, u_tint);
    vec3 liquidBg = mix(bgThrough * exp(-absorb * dMax * 1.4), liquidCol, 0.56 + 0.16 * u_tint);

    // sample the cell center ray so glyphs inside the bottle are never sliced mid-character
    vec2 pxCell = (cell + 0.5) * u_cell;
    vec2 uvCell = (pxCell * 2.0 - u_resolution) / min(u_resolution.x, u_resolution.y);
    vec3 fwd = normalize(-ro);
    vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, fwd);
    vec3 rdCell = normalize(uvCell.x * right + uvCell.y * up + 2.6 * fwd);

    float cMat, cNear;
    float ct = traceLamp(ro, rdCell, cMat, cNear);
    float cWaxHit = -1.0;
    vec3 cp = p;
    vec3 cIn = inside;
    if (ct >= 0.0 && cMat >= 2.5) {
      cp = ro + rdCell * ct;
      vec3 cn = normalLamp(cp);
      cIn = refract(rdCell, cn, 1.0 / 1.44);
      if (dot(cIn, cIn) == 0.0) cIn = reflect(rdCell, cn);
      cWaxHit = traceWaxInside(cp, cIn, dummyMin, dummyGlow, exitP);
    } else {
      // edge cell overlapping the glass wall: fall back to the pixel's refracted ray
      cWaxHit = traceWaxInside(p, inside, dummyMin, dummyGlow, exitP);
    }

    through = liquidBg;
    if (cWaxHit >= 0.0) {
      vec3 pw = cp + cIn * cWaxHit;
      vec3 nw = normalWax(pw);
      float hw = pw.y - LAMP_Y0;
      float heightT = clamp((hw - LAMP_GLASS_BOT) / (LAMP_GLASS_TOP - LAMP_GLASS_BOT), 0.0, 1.0);
      float wLight = max(dot(nw, normalize(vec3(-0.35, -0.5, 0.65))), 0.0);
      float wRim = pow(max(1.0 - max(dot(nw, -cIn), 0.0), 0.0001), 1.9);
      float flow = sin(pw.x * 11.0 + u_time * 1.4) * sin(pw.y * 10.0 - u_time * 1.8);
      float seed = hash(cell);
      float tick = floor(u_time * (6.0 + seed * 10.0));
      float density = 0.34 + (1.0 - heightT * 0.35) * 0.22 + wLight * 0.36 + wRim * 0.22 + flow * 0.16 + u_bass * 0.16;
      float heat = 0.0;
      if (u_thermal > 0.5) {
        float wDepth = waxThickness(pw, cIn);
        heat = clamp(pow(wDepth / 0.36, 0.76) + (1.0 - heightT) * 0.10 + u_bass * 0.10 + u_shockwave * 0.08, 0.0, 1.0);
        density = mix(density, 0.16 + heat * 0.84, 0.80);
      }
      density += (hash(cell + tick) - 0.5) * (0.08 + u_treble * 0.6);
      density = clamp(density + u_shockwave * 0.12, 0.14, 1.0);

      float idx = floor(density * (u_glyphCount - 1.0) + 0.5);
      float ink = texture(u_glyphs, vec2((idx + local.x) / u_glyphCount, 1.0 - local.y)).r;

      vec3 glyphCol;
      if (u_thermal > 0.5) {
        glyphCol = thermalRamp(heat);
      } else {
        glyphCol = mix(mainWax, hotWax, smoothstep(0.45, 0.95, density));
        glyphCol = mix(glyphCol, compWax, smoothstep(0.35, 0.95, flow) * 0.55);
      }
      through = mix(liquidBg, glyphCol * 1.08, ink);
    }
  } else {
    waxHit = traceWaxInside(p, inside, minWaxDist, glowAcc, exitP);
    if (waxHit >= 0.0) {
      vec3 pw = p + inside * waxHit;
      vec3 nw = normalWax(pw);
      float hw = pw.y - LAMP_Y0;
      float heightT = clamp((hw - LAMP_GLASS_BOT) / (LAMP_GLASS_TOP - LAMP_GLASS_BOT), 0.0, 1.0);

      if (u_thermal > 0.5) {
        float wDepth = waxThickness(pw, inside);
        float heat = clamp(pow(wDepth / 0.36, 0.76) + (1.0 - heightT) * 0.10 + u_bass * 0.10 + u_shockwave * 0.08, 0.0, 1.0);
        float waxSpec = pow(max(dot(reflect(inside, nw), normalize(vec3(-0.4, 0.85, 0.6))), 0.0001), 28.0) * 0.24;
        through = thermalRamp(heat) + waxSpec;
      } else {
        vec3 bulbDir = normalize(vec3(0.0, LAMP_Y0 + 0.52, 0.0) - pw);
        float underLit = max(dot(nw, bulbDir) * 0.5 + 0.5, 0.0);
        float keyLit = max(dot(nw, normalize(vec3(-0.5, 0.6, 0.7))) * 0.5 + 0.5, 0.0);
        float rim = pow(max(1.0 - max(dot(nw, -inside), 0.0), 0.0001), 2.1);

        float heat = clamp((1.0 - heightT * 0.68) * (0.42 + 0.58 * underLit) + u_bass * 0.24 + u_shockwave * 0.12, 0.0, 1.35);
        vec3 waxCol = mix(coolWax, mainWax, smoothstep(0.08, 0.58, heat * 0.74 + keyLit * 0.34));
        waxCol = mix(waxCol, hotWax, smoothstep(0.60, 1.12, heat) * (0.68 + 0.32 * underLit));
        waxCol = mix(waxCol, compWax, rim * heightT * 0.35);

        float waxSpec = pow(max(dot(reflect(inside, nw), normalize(vec3(-0.4, 0.85, 0.6))), 0.0001), 28.0) * 0.34;
        float liquidVeil = exp(-waxHit * mix(0.18, 0.36, u_tint));
        through = mix(liquidCol * 0.5, waxCol + waxSpec, liquidVeil);
        through += hotWax * (0.09 + u_bass * 0.11) * (1.0 - heightT * 0.55);
      }
    } else {
      float hExit = exitP.y - LAMP_Y0;
      if (hExit <= LAMP_GLASS_BOT + 0.005 || hExit >= LAMP_GLASS_TOP - 0.005) {
        // rays hitting the inner base heater plate or top cap interior
        vec3 plateGlow = mix(mainWax, hotWax, smoothstep(0.7, 0.54, hExit));
        through = mix(liquidCol * 0.45, plateGlow * (0.48 + u_bass * 0.32), smoothstep(0.82, 0.54, hExit));
      } else {
        vec3 m = -normalLampGlass(exitP);
        vec3 bgThrough;
        for (int c = 0; c < 3; c++) {
          vec3 outDir = refract(inside, m, 1.42 + 0.015 * float(c));
          if (dot(outDir, outDir) == 0.0) outDir = reflect(inside, m);
          bgThrough[c] = seen(exitP, outDir, c);
        }
        vec3 absorb = mix(vec3(0.45, 0.42, 0.40), (1.0 - u_palette[1]) * 1.4 + 0.38, u_tint);
        through = bgThrough * exp(-absorb * length(exitP - p) * 1.45);
        through = mix(through, liquidCol, 0.42 + 0.18 * u_tint);
      }
      through += glowCol * glowAcc * (0.36 + u_bass * 0.38);
      // crisp faint halo right along the wax edges
      through += mainWax * exp(-minWaxDist * 26.0) * (0.10 + u_bass * 0.08);
    }
  }

  // combine outer glass fresnel reflection and crisp studio highlights
  float ndotv = max(1.0 - max(dot(n, -rd), 0.0), 0.0001);
  float fresnel = 0.035 + 0.965 * pow(ndotv, 4.2);
  vec3 refl = reflect(rd, n);
  vec3 env = studio(refl);
  through = through / (1.0 + through * 0.38) * 1.12;
  vec3 col = mix(through, env, fresnel * (u_ascii > 0.5 ? 0.58 : 0.72));

  // sleek vertical curved-glass softbox streaks
  float keySpec = pow(max(dot(refl, normalize(vec3(-0.62, 0.28, 0.72))), 0.0001), 90.0) * 0.88;
  float fillSpec = pow(max(dot(refl, normalize(vec3(0.76, 0.22, 0.58))), 0.0001), 56.0) * 0.44;
  col += keySpec + fillSpec;
  col += mix(vec3(0.76, 0.80, 0.85), u_palette[2], u_tint) * pow(ndotv, 3.2) * 0.22;
  return col;
}

void main() {
  vec2 cell = floor(gl_FragCoord.xy / u_cell);
  vec2 local = fract(gl_FragCoord.xy / u_cell);
  // keep full resolution in lava mode so only the internal wax blobs turn ascii
  vec2 px = (u_ascii > 0.5 && u_lava < 0.5) ? (cell + 0.5) * u_cell : gl_FragCoord.xy;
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

  if (u_lava > 0.5) {
    fragColor = vec4(glassLamp(ro, rd, cell, local), 1.0);
    return;
  }

  fragColor = vec4(u_ascii > 0.5 ? ascii(ro, rd, cell, local) : glass(ro, rd), 1.0);
}

