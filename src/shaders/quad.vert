/*
★ quad.vert

glsl vertex shader

- takes 2d triangle coordinates (a_position) passed by webglRenderer.js and
  outputs to gl_Position

allows for raymarching - using a flat rectangle to cover viewport where all 3d geometry is calculated
using math inside fragment shader (liquid.frag)

*/

#version 300 es
in vec2 a_position;

// passthrough fullscreen quad
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}

 