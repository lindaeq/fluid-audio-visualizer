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

// smooth blob blend
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// combine all metaballs into one sdf
float mapScene(vec2 p) {
  float d = 100.0;
  float dynamicK = u_viscosity + u_mid * 0.15;

  for (int i = 0; i < 8; i++) {
    float radius = u_blobs[i].z * (1.0 + u_bass * 0.35);
    float blobDist = length(p - u_blobs[i].xy) - radius;
    d = smin(d, blobDist, dynamicK);
  }
  return d;
}

void main() {
  // centered aspect-corrected coords
  vec2 uv = (gl_FragCoord.xy * 2.0 - u_resolution) / min(u_resolution.x, u_resolution.y);

  // radial beat ripple
  float distFromCenter = length(uv);
  uv += normalize(uv + 0.0001) * sin(distFromCenter * 18.0 - u_time * 8.0) * 0.03 * u_shockwave;

  float d = mapScene(uv);

  // fake 3d normal from sdf slope
  vec2 eps = vec2(0.002, 0.0);
  vec3 normal = normalize(vec3(
    mapScene(uv + eps.xy) - mapScene(uv - eps.xy),
    mapScene(uv + eps.yx) - mapScene(uv - eps.yx),
    0.04
  ));

  vec3 bg = vec3(0.04, 0.03, 0.08);
  vec3 baseColor = mix(
    vec3(0.95, 0.15, 0.55),
    vec3(0.15, 0.85, 0.95),
    0.5 + 0.5 * sin(uv.x * 2.0 + u_time + u_treble * 3.0)
  );

  // lighting
  vec3 lightDir = normalize(vec3(0.6, 0.8, 1.0));
  float diff = max(dot(normal, lightDir), 0.0);
  float spec = pow(max(dot(reflect(-lightDir, normal), vec3(0.0, 0.0, 1.0)), 0.0), 24.0);
  float fresnel = pow(1.0 - max(dot(normal, vec3(0.0, 0.0, 1.0)), 0.0), 3.0);

  vec3 liquid = baseColor * (0.35 + 0.65 * diff)
              + vec3(1.0) * spec * 0.85
              + vec3(0.6, 0.9, 1.0) * fresnel * 0.5;

  // edge mask + outer glow
  float mask = 1.0 - smoothstep(-0.005, 0.005, d);
  float glow = exp(-max(d, 0.0) * 6.0) * (0.35 + u_bass * 0.4);

  vec3 finalColor = mix(bg + baseColor * glow, liquid, mask);
  fragColor = vec4(finalColor, 1.0);
}

