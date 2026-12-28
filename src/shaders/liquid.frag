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
uniform vec3 u_blobs[8];

// colour theme: shadow, main, highlight, complement
uniform vec3 u_palette[4];
uniform float u_tint;      // 0 = clear glass, 1 = a colour dot is selected
uniform float u_ascii;     // 0 or 1
uniform vec2 u_cell;       // ascii cell size in device pixels
uniform sampler2D u_glyphs;
uniform float u_glyphCount;

const vec3 BG = vec3(0.122);

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float mapScene(vec2 p) {
  float d = 100.0;
  float k = u_viscosity + u_mid * 0.15;
  for (int i = 0; i < 8; i++) {
    float radius = u_blobs[i].z * (1.0 + u_bass * 0.35);
    d = smin(d, length(p - u_blobs[i].xy) - radius, k);
  }
  return d;
}

vec2 toUv(vec2 px) {
  vec2 uv = (px * 2.0 - u_resolution) / min(u_resolution.x, u_resolution.y);
  float r = length(uv);
  return uv + normalize(uv + 0.0001) * sin(r * 18.0 - u_time * 8.0) * 0.03 * u_shockwave;
}

// rounded "droplet" normal built from the 2d distance field
vec3 surfaceNormal(vec2 p, float d) {
  vec2 e = vec2(0.004, 0.0);
  vec2 g = vec2(mapScene(p + e.xy) - mapScene(p - e.xy),
                mapScene(p + e.yx) - mapScene(p - e.yx));
  // keeping the gradient length (not normalising) avoids sharp creases where drops merge
  g /= 2.0 * e.x;
  g /= max(length(g), 1.0);
  float t = clamp(-d / 0.16, 0.0, 1.0);
  return normalize(vec3(g * (1.0 - t), sqrt(t * (2.0 - t)) + 0.001));
}

// soft studio lights that are only seen through (and on) the glass
float environment(vec2 p) {
  float a = sin(p.x * 2.6 + p.y * 1.7 + u_time * 0.35);
  float b = sin(p.y * 4.1 - p.x * 1.2 - u_time * 0.22);
  return 0.10 + 0.16 * smoothstep(0.35, 1.0, a) + 0.09 * smoothstep(0.55, 1.0, b);
}

vec3 glass(vec2 uv) {
  float d = mapScene(uv);

  // faint shadow and caustic light around each drop
  float shadow = exp(-max(mapScene(uv + vec2(-0.03, 0.06)), 0.0) * 14.0);
  float halo = exp(-max(d, 0.0) * 9.0);
  vec3 outside = BG * (1.0 - 0.28 * shadow)
               + mix(vec3(0.5), u_palette[1], u_tint) * halo * (0.035 + u_bass * 0.09);

  float aa = 2.0 / min(u_resolution.x, u_resolution.y);
  float mask = 1.0 - smoothstep(-aa, aa, d);
  if (mask <= 0.0) return outside;

  vec3 n = surfaceNormal(uv, d);
  vec2 bend = -n.xy * (0.22 + u_bass * 0.12);

  // slight colour splitting at the edges, like a lens
  vec3 refracted = vec3(environment(uv + bend * 0.92),
                        environment(uv + bend),
                        environment(uv + bend * 1.08));

  vec3 body = BG * 0.7 + refracted;
  body *= mix(vec3(1.0), 0.55 + u_palette[1] * 0.75, u_tint * 0.7);

  float fresnel = pow(1.0 - n.z, 2.2);
  vec3 l1 = normalize(vec3(-0.55, 0.75, 0.6));
  vec3 l2 = normalize(vec3(0.65, -0.6, 0.45));
  float spec = pow(max(dot(n, l1), 0.0), 60.0) * 0.9
             + pow(max(dot(n, l2), 0.0), 24.0) * (0.3 + u_treble * 0.5);
  vec3 rim = mix(vec3(0.85, 0.89, 0.93), u_palette[2], u_tint);

  vec3 col = body + rim * fresnel * 0.55 + vec3(spec);
  return mix(outside, col, mask);
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 ascii() {
  vec2 cell = floor(gl_FragCoord.xy / u_cell);
  vec2 local = fract(gl_FragCoord.xy / u_cell);
  vec2 uv = toUv((cell + 0.5) * u_cell);
  float d = mapScene(uv);
  float seed = hash(cell);

  // characters outside the blobs: a short, sparse spray that grows with bass
  float spray = exp(-max(d, 0.0) * (11.0 - u_bass * 6.0));
  if (d > 0.0 && (spray < 0.12 || seed > spray * 0.8)) return BG;

  vec3 n = d < 0.0 ? surfaceNormal(uv, d) : vec3(0.0, 0.0, 1.0);
  float light = max(dot(n, normalize(vec3(-0.5, 0.7, 0.6))), 0.0);

  // currents moving through the liquid
  float flow = sin(uv.x * 7.0 + sin(uv.y * 5.0 + u_time * 1.3) * 2.0 - u_time * 2.0)
             * sin(uv.y * 8.0 + sin(uv.x * 4.0 - u_time) * 2.0 + u_time * 1.6);
  float rings = sin(d * 45.0 + u_time * 7.0);

  float density = d < 0.0
    ? 0.22 + light * 0.45 + flow * 0.28 + (1.0 - n.z) * 0.25 + rings * u_mid * 0.18
    : spray * 0.3;

  // treble makes characters flicker
  float tick = floor(u_time * (6.0 + seed * 10.0));
  density += (hash(cell + tick) - 0.5) * (0.08 + u_treble * 0.7);
  density = clamp(density + u_shockwave * 0.12, 0.08, 1.0);

  float index = floor(density * (u_glyphCount - 1.0) + 0.5);
  float ink = texture(u_glyphs, vec2((index + local.x) / u_glyphCount, 1.0 - local.y)).r;

  vec3 col = mix(u_palette[0], u_palette[1], smoothstep(0.1, 0.6, density));
  col = mix(col, u_palette[2], smoothstep(0.65, 1.0, density));
  col = mix(col, u_palette[3], smoothstep(0.35, 0.95, flow) * 0.85);
  if (d > 0.0) col *= 0.75;

  return BG + (col - BG) * ink;
}

void main() {
  vec3 col = u_ascii > 0.5 ? ascii() : glass(toUv(gl_FragCoord.xy));
  fragColor = vec4(col, 1.0);
}
