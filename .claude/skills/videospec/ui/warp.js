// Shows pictures of a still scene from where the camera is by now, not from where it was when they were drawn. Every
// picture comes with how far away everything in it is. That makes it a relief, which is drawn again for every frame of
// the screen; and what earlier pictures saw is blended into the next one, so the noise of quick ones calms down.

const RELIEF = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D far; uniform mat4 move; uniform vec4 lens; uniform ivec2 grid; 
out vec2 at;
void main() {
  ivec2 g = ivec2(gl_VertexID % (grid.x + 2), gl_VertexID / (grid.x + 2)) - 1, near = clamp(g, ivec2(0), grid - 1), last = textureSize(far, 0) - 1;
  at = vec2(near) / vec2(grid - 1);
  float deep = clamp(texelFetch(far, ivec2(at * vec2(last) + .5), 0).r, .02, 2000.);
  vec2 p = at + vec2(g - near) * .5; // one more ring outside the picture, so a quick turn shows its edge drawn out and not a hole
  vec4 c = move * vec4((p.x - .5) * deep / lens.x, (.5 - p.y) * lens.y * deep / lens.x, -deep, 1.);
  gl_Position = vec4(c.x * lens.z * 2., c.y * lens.z * 2. * lens.w, -c.z - .02, -c.z);
}`;
const PAINT = `#version 300 es
precision highp float;
uniform sampler2D image; in vec2 at; out vec4 color;
void main() { color = vec4(texture(image, at).rgb, 1.); }`;
const COVER = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4. - 1., 0., 1.); }`;
// Every point of the new picture looks up where it was in the last one, and whether the same thing was seen there. How
// many samples stand behind a point is kept in alpha.
const BLEND = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D fresh, far, before, farBefore; uniform mat4 move; uniform vec4 lens; uniform float samples, same; out vec4 color;
const float MOST = 20.;
vec3 sharp(sampler2D image, vec2 at) { // Catmull-Rom, since plain smoothing would blur a bit more with every picture
  vec2 size = vec2(textureSize(image, 0)), p = at * size, a = floor(p - .5) + .5, f = p - a;
  vec2 w0 = f * (-.5 + f * (1. - .5 * f)), w1 = 1. + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2. - 1.5 * f)), w3 = f * f * (-.5 + .5 * f), w = w1 + w2;
  vec2 x0 = (a - 1.) / size, x1 = (a + w2 / w) / size, x2 = (a + 2.) / size;
  vec4 c = vec4(texture(image, x1).rgb, 1.) * w.x * w.y + vec4(texture(image, vec2(x0.x, x1.y)).rgb, 1.) * w0.x * w.y + vec4(texture(image, vec2(x2.x, x1.y)).rgb, 1.) * w3.x * w.y
    + vec4(texture(image, vec2(x1.x, x0.y)).rgb, 1.) * w.x * w0.y + vec4(texture(image, vec2(x1.x, x2.y)).rgb, 1.) * w.x * w3.y;
  return clamp(c.rgb / c.a, 0., 1.);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), last = textureSize(fresh, 0) - 1; vec2 at = (vec2(p) + .5) / vec2(last + 1);
  vec3 now = texelFetch(fresh, p, 0).rgb;
  float deep = clamp(texelFetch(far, ivec2(at * vec2(textureSize(far, 0))), 0).r, .02, 2000.);
  vec4 c = move * vec4((at.x - .5) * deep / lens.x, (.5 - at.y) * lens.y * deep / lens.x, -deep, 1.);
  float there = -c.z; vec2 was = vec2(.5 + c.x * lens.z / there, .5 - c.y * lens.z * lens.w / there);
  float off = 1e9; ivec2 size = textureSize(farBefore, 0), corner = ivec2(floor(was * vec2(size) - .5));
  for (int i = 0; i < 4; i++) off = min(off, abs(texelFetch(farBefore, clamp(corner + ivec2(i % 2, i / 2), ivec2(0), size - 1), 0).r - there));
  float weight = 1., behind = samples;
  if (there > .02 && was == clamp(was, 0., 1.) && off < .03 * there + .01) {
    float had = texture(before, was).a * 255.;
    weight = max(samples / (samples + had), min(1., samples / 48.));
    behind = same > 0. ? max(samples, had) : samples + had;
    vec3 low = now, high = now; // what shines changes with the view: colors far from everything around are old
    for (int i = 0; i < 9; i++) { vec3 k = texelFetch(fresh, clamp(p + ivec2(i % 3 - 1, i / 3 - 1) * 2, ivec2(0), last), 0).rgb; low = min(low, k); high = max(high, k); }
    now = mix(clamp(sharp(before, was), low - .15, high + .15), now, weight);
  }
  color = vec4(now, min(behind, MOST) / 255.);
}`;

/** The way from one camera to another, as a matrix. Cameras are 16 numbers, camera to world, column by column. */
export function between(from, to) {
  const out = new Float32Array(16), d = [0, 1, 2].map((i) => from[12 + i] - to[12 + i]);
  for (let row = 0; row < 3; row++) {
    const axis = [to[row * 4], to[row * 4 + 1], to[row * 4 + 2]], dot = (x, y, z) => axis[0] * x + axis[1] * y + axis[2] * z;
    for (let col = 0; col < 3; col++) out[col * 4 + row] = dot(from[col * 4], from[col * 4 + 1], from[col * 4 + 2]);
    out[12 + row] = dot(...d);
  }
  out[15] = 1;
  return out;
}

/** Gives { add(head, bytes), draw(camera, lens) }, or null in a browser without WebGL 2. */
export function warp(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const program = (...sources) => {
    const p = gl.createProgram(), names = {};
    [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].forEach((kind, i) => { const s = gl.createShader(kind); gl.shaderSource(s, sources[i]); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); });
    gl.linkProgram(p);
    return { p, u: (name) => (names[name] ??= gl.getUniformLocation(p, name)) };
  };
  const relief = program(RELIEF, PAINT), blend = program(COVER, BLEND);
  const texture = (smooth) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, smooth ? gl.LINEAR : gl.NEAREST);
    return t;
  };
  const target = () => ({ image: texture(true), far: texture(false), frame: gl.createFramebuffer(), width: 0, height: 0 });
  const fit = (t, width, height) => {
    if (t.width === width && t.height === height) return t;
    Object.assign(t, { width, height });
    gl.bindTexture(gl.TEXTURE_2D, t.image);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.image, 0);
    return t;
  };
  const fresh = texture(false), index = gl.createBuffer();
  let shown = target(), spare = target(), known = false, mesh = '';
  gl.bindVertexArray(gl.createVertexArray());

  function shape(cols, rows) {
    if (mesh === `${cols} ${rows}`) return;
    mesh = `${cols} ${rows}`;
    const wide = cols + 2, list = new Uint32Array((cols + 1) * (rows + 1) * 6);
    let n = 0;
    for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) { const a = y * wide + x; list.set([a, a + 1, a + wide, a + 1, a + wide + 1, a + wide], n); n += 6; }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, list, gl.STATIC_DRAW);
    shape.count = n;
  }
  /** Draw what `from` shows as another camera sees it. */
  function paint(from, camera, lens, ratio) {
    const cols = Math.min(320, from.cols), rows = Math.max(2, Math.round((cols * from.rows) / from.cols));
    shape(cols, rows);
    gl.useProgram(relief.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, from.image);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, from.far);
    gl.uniform1i(relief.u('image'), 0); gl.uniform1i(relief.u('far'), 1);
    gl.uniformMatrix4fv(relief.u('move'), false, between(from.camera, camera));
    gl.uniform4f(relief.u('lens'), from.lens, from.height / from.width, lens, ratio);
    gl.uniform2i(relief.u('grid'), cols, rows);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, shape.count, gl.UNSIGNED_INT, 0);
  }

  return {
    add(head, bytes) {
      const { width, height, depth } = head, colors = width * height * 4;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fresh);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes.subarray(0, colors));
      const to = fit(spare, width, height);
      gl.bindTexture(gl.TEXTURE_2D, to.far);
      if (depth) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, depth.width, depth.height, 0, gl.RED, gl.HALF_FLOAT, new Uint16Array(bytes.slice(colors).buffer));
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 2, 2, 0, gl.RED, gl.FLOAT, new Float32Array(4).fill(3)); // turning is still exact
      Object.assign(to, { camera: head.camera, lens: head.lens, cols: depth?.width ?? 2, rows: depth?.height ?? 2 });
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      gl.viewport(0, 0, width, height);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(blend.p);
      const was = known ? shown : to;
      [fresh, to.far, known ? shown.image : fresh, was.far].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(blend.u(['fresh', 'far', 'before', 'farBefore'][i]), i); });
      gl.uniformMatrix4fv(blend.u('move'), false, between(head.camera, was.camera));
      gl.uniform4f(blend.u('lens'), head.lens, height / width, was.lens, was.width / was.height);
      gl.uniform1f(blend.u('samples'), head.samples);
      gl.uniform1f(blend.u('same'), known && head.camera.every((x, i) => x === was.camera[i]) ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      [shown, spare] = [to, shown];
      known = true;
    },
    draw(camera, lens) {
      if (!known) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      paint(shown, camera, lens, canvas.width / canvas.height);
    },
    end() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}
