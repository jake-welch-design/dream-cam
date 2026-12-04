const VERT_QUAD = `
precision highp float;
attribute vec3 aPosition;
void main() {
  gl_Position = vec4(aPosition.xy * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAG_HEAD = `
precision highp float;
uniform vec2 uResolution;
`;

const FRAG_SOURCE =
  FRAG_HEAD +
  `
uniform sampler2D uTex;
uniform vec2 uSrcSize;
uniform float uMirror;
uniform float uFlipY;
uniform float uZoom;

vec3 sampleBicubic(sampler2D tex, vec2 uv, vec2 texSize) {
  vec2 pixel = uv * texSize - 0.5;
  vec2 f = fract(pixel);
  vec2 base = (floor(pixel) + 0.5) / texSize;
  vec2 texel = 1.0 / texSize;

  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);

  vec2 g0 = w0 + w1;
  vec2 g1 = w2 + w3;
  vec2 h0 = (w1 / max(g0, vec2(0.0001))) - 1.0;
  vec2 h1 = (w3 / max(g1, vec2(0.0001))) + 1.0;

  vec2 uv00 = clamp(base + vec2(h0.x, h0.y) * texel, vec2(0.001), vec2(0.999));
  vec2 uv10 = clamp(base + vec2(h1.x, h0.y) * texel, vec2(0.001), vec2(0.999));
  vec2 uv01 = clamp(base + vec2(h0.x, h1.y) * texel, vec2(0.001), vec2(0.999));
  vec2 uv11 = clamp(base + vec2(h1.x, h1.y) * texel, vec2(0.001), vec2(0.999));

  vec3 c00 = texture2D(tex, uv00).rgb;
  vec3 c10 = texture2D(tex, uv10).rgb;
  vec3 c01 = texture2D(tex, uv01).rgb;
  vec3 c11 = texture2D(tex, uv11).rgb;

  vec3 row0 = c00 * g0.x + c10 * g1.x;
  vec3 row1 = c01 * g0.x + c11 * g1.x;
  return max(row0 * g0.y + row1 * g1.y, vec3(0.0));
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;

  float srcAspect = uSrcSize.x / max(uSrcSize.y, 1.0);
  float dstAspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 scale = vec2(1.0);
  if (srcAspect > dstAspect) {
    scale.x = dstAspect / srcAspect;
  } else {
    scale.y = srcAspect / dstAspect;
  }

  float zoom = max(uZoom, 1.0);
  vec2 tuv = (uv - 0.5) * (scale / zoom) + 0.5;

  if (uMirror > 0.5) tuv.x = 1.0 - tuv.x;
  if (uFlipY > 0.5) tuv.y = 1.0 - tuv.y;

  tuv = clamp(tuv, vec2(0.001), vec2(0.999));
  vec3 col = sampleBicubic(uTex, tuv, max(uSrcSize, vec2(2.0)));
  gl_FragColor = vec4(col, 1.0);
}
`;

const FRAG_DOWN =
  FRAG_HEAD +
  `
uniform sampler2D uTex;
uniform vec2 uSrcTexel;

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 c = texture2D(uTex, uv + uSrcTexel * vec2(-0.5, -0.5)).rgb;
  c += texture2D(uTex, uv + uSrcTexel * vec2( 0.5, -0.5)).rgb;
  c += texture2D(uTex, uv + uSrcTexel * vec2(-0.5,  0.5)).rgb;
  c += texture2D(uTex, uv + uSrcTexel * vec2( 0.5,  0.5)).rgb;
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

const FRAG_BRIGHT =
  FRAG_HEAD +
  `
uniform sampler2D uTex;
uniform vec2 uSrcTexel;
uniform float uThreshold;
uniform float uKnee;

vec3 fetch(vec2 uv) {
  vec3 c = texture2D(uTex, uv + uSrcTexel * vec2(-0.5, -0.5)).rgb;
  c += texture2D(uTex, uv + uSrcTexel * vec2( 0.5, -0.5)).rgb;
  c += texture2D(uTex, uv + uSrcTexel * vec2(-0.5,  0.5)).rgb;
  c += texture2D(uTex, uv + uSrcTexel * vec2( 0.5,  0.5)).rgb;
  return c * 0.25;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 c = fetch(uv);

  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = max(uKnee, 0.0001);
  float soft = clamp(luma - uThreshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee);
  float contrib = max(soft, luma - uThreshold) / max(luma, 0.0001);

  gl_FragColor = vec4(c * contrib, 1.0);
}
`;

const FRAG_BLUR =
  FRAG_HEAD +
  `
uniform sampler2D uTex;
uniform vec2 uDir;

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 c = texture2D(uTex, uv).rgb * 0.1964825501511404;
  c += (texture2D(uTex, uv + uDir * 1.411764705882353).rgb +
        texture2D(uTex, uv - uDir * 1.411764705882353).rgb) * 0.2969069646728344;
  c += (texture2D(uTex, uv + uDir * 3.2941176470588234).rgb +
        texture2D(uTex, uv - uDir * 3.2941176470588234).rgb) * 0.09447039785044732;
  c += (texture2D(uTex, uv + uDir * 5.176470588235294).rgb +
        texture2D(uTex, uv - uDir * 5.176470588235294).rgb) * 0.010381362401148057;
  gl_FragColor = vec4(c, 1.0);
}
`;

const FRAG_STREAK =
  FRAG_HEAD +
  `
uniform sampler2D uTex;
uniform float uStep;
uniform float uGain;

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = -8; i <= 8; i++) {
    float fi = float(i);
    float x = uv.x + uStep * fi;
    float inside = step(0.0, x) * step(x, 1.0);
    float w = exp(-abs(fi) * 0.32) * inside;
    sum += texture2D(uTex, vec2(x, uv.y)).rgb * w;
    total += w;
  }
  gl_FragColor = vec4(sum / max(total, 0.0001) * uGain, 1.0);
}
`;

const FRAG_COMPOSITE =
  FRAG_HEAD +
  `
uniform sampler2D uSrc;
uniform sampler2D uSoft;
uniform sampler2D uBloomNear;
uniform sampler2D uBloomMid;
uniform sampler2D uBloomWide;
uniform sampler2D uStreak;

uniform float uGlow;
uniform float uDiffuse;
uniform float uStreakAmount;
uniform float uGrain;
uniform float uFlash;
uniform float uTime;

vec3 screenBlend(vec3 a, vec3 b) {
  return 1.0 - (1.0 - a) * (1.0 - b);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec2 centered = uv - 0.5;
  float r = length(centered);

  vec3 base = texture2D(uSrc, uv).rgb;
  vec3 soft = texture2D(uSoft, uv).rgb;

  vec2 ca = centered * 0.008;
  vec3 wide = vec3(
    texture2D(uBloomWide, uv + ca).r,
    texture2D(uBloomWide, uv).g,
    texture2D(uBloomWide, uv - ca).b
  );

  vec3 near = texture2D(uBloomNear, uv).rgb * vec3(1.00, 0.84, 0.74);
  vec3 mid = texture2D(uBloomMid, uv).rgb * vec3(0.98, 0.96, 1.00);
  wide *= vec3(0.84, 0.91, 1.00);
  vec3 streak = texture2D(uStreak, uv).rgb * vec3(0.78, 0.88, 1.00);

  vec3 col = mix(base, screenBlend(base, soft * 0.6), uDiffuse);

  col += (near * 0.9 + mid * 0.8 + wide * 1.25) * uGlow;
  col += streak * uStreakAmount;

  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(col, vec3(l), 0.12);
  col = col * 0.93 + vec3(0.030, 0.034, 0.048);

  col = col / (1.0 + col * 0.32) * 1.12;

  col *= 1.0 - smoothstep(0.34, 0.98, r) * 0.34;

  float n = fract(sin(dot(gl_FragCoord.xy + vec2(uTime), vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) * uGrain;

  col = mix(col, vec3(1.0), uFlash);

  gl_FragColor = vec4(col, 1.0);
}
`;
