#version 300 es
in vec2 a_position;

// passthrough fullscreen quad
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}

 