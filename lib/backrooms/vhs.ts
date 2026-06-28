// Analog VHS / PS1-era post-processing shader.
// Scanlines, chromatic aberration, film grain, vignette, tape warping,
// occasional glitch jumps, and a "reality distortion" wobble driven by uniforms.

export const VHSShader = {
  uniforms: {
    tDiffuse: { value: null as unknown as null },
    time: { value: 0 },
    resolution: { value: [1280, 720] as [number, number] },
    enabled: { value: 1 },
    grainAmount: { value: 0.09 },
    aberration: { value: 0.0018 },
    scanlineAmount: { value: 0.12 },
    vignette: { value: 0.55 },
    glitch: { value: 0 }, // 0..1 spike for tracking errors
    distortion: { value: 0 }, // 0..1 reality distortion / chase warp
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float time;
    uniform vec2 resolution;
    uniform float enabled;
    uniform float grainAmount;
    uniform float aberration;
    uniform float scanlineAmount;
    uniform float vignette;
    uniform float glitch;
    uniform float distortion;
    varying vec2 vUv;

    float rand(vec2 co){
      return fract(sin(dot(co.xy, vec2(12.9898,78.233))) * 43758.5453);
    }

    void main() {
      vec2 uv = vUv;

      if (enabled < 0.5) {
        gl_FragColor = texture2D(tDiffuse, uv);
        return;
      }

      // Reality distortion: low frequency wobble of the whole frame.
      float warp = distortion;
      uv.x += sin(uv.y * 14.0 + time * 2.3) * 0.0035 * (0.4 + warp * 4.0);
      uv.y += cos(uv.x * 10.0 + time * 1.7) * 0.0025 * (0.4 + warp * 4.0);

      // Horizontal tracking tear (occasional glitch).
      float lineNoise = rand(vec2(floor(uv.y * 120.0), floor(time * 12.0)));
      float tear = step(0.985 - glitch * 0.5, lineNoise) * (glitch * 0.06 + 0.01);
      uv.x += tear;

      // Vertical roll jump on heavy glitch.
      uv.y = fract(uv.y + step(0.92, rand(vec2(floor(time*6.0), 3.0))) * glitch * 0.04);

      // Chromatic aberration scaled toward edges.
      float ab = aberration * (1.0 + warp * 6.0);
      vec2 dir = uv - 0.5;
      float r = texture2D(tDiffuse, uv + dir * ab).r;
      float g = texture2D(tDiffuse, uv).g;
      float b = texture2D(tDiffuse, uv - dir * ab).b;
      vec3 col = vec3(r, g, b);

      // Scanlines.
      float scan = sin(uv.y * resolution.y * 1.6) * 0.5 + 0.5;
      col *= 1.0 - scanlineAmount * scan;

      // Subtle horizontal VHS noise bands.
      float band = rand(vec2(0.0, floor(uv.y * 80.0) + floor(time * 3.0)));
      col *= 1.0 - 0.05 * step(0.96, band);

      // Film grain.
      float grain = rand(uv * resolution * 0.5 + time) - 0.5;
      col += grain * grainAmount;

      // Vignette.
      float vig = smoothstep(0.9, 0.25, length(dir) * (1.0 + vignette));
      col *= mix(1.0, vig, vignette);

      // Slight warm tint + reduced contrast (aged tape).
      col = pow(col, vec3(0.95));
      col *= vec3(1.04, 1.0, 0.92);

      // Desaturate a touch and crush blacks under distortion.
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col, vec3(luma), 0.08 + warp * 0.25);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
}
