(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const canObserve = typeof IntersectionObserver === 'function';
  const visibleThreshold = 0.2;
  const canvas = byId('assembly-step-canvas');
  if (!canvas) return;

  const data = window.icosAssemblySteps;
  const selection = byId('assembly-step-select');
  const scrubber = byId('assembly-step-scrub');
  const previous = byId('assembly-step-prev');
  const next = byId('assembly-step-next');
  const play = byId('assembly-step-play');
  const reset = byId('assembly-step-reset');
  const zoomIn = byId('assembly-step-zoom-in');
  const zoomOut = byId('assembly-step-zoom-out');
  const shell = byId('assembly-step-shell');
  const status = byId('assembly-step-status');
  const caption = byId('assembly-step-caption');
  const counter = byId('assembly-step-counter');
  const controls = [selection, scrubber, previous, next, play, reset, zoomIn, zoomOut, shell].filter(Boolean);
  let request = 0;
  let unavailable = false;

  function showError() {
    unavailable = true;
    if (request) cancelAnimationFrame(request);
    for (const control of controls) control.disabled = true;
    if (status) {
      status.textContent = 'The assembly explorer requires WebGL.';
      status.hidden = false;
    }
  }

  if (!data?.stages?.length || !selection || !scrubber) {
    showError();
    return;
  }

  try {
    const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
    if (!gl || !gl.getExtension('OES_standard_derivatives')) {
      showError();
      return;
    }

    function compile(kind, source) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }

    const vertex = compile(gl.VERTEX_SHADER, `
      attribute vec3 aPosition;
      uniform mat4 uPart;
      uniform mat4 uOrientation;
      uniform mat4 uViewProjection;
      varying vec3 vWorld;
      void main() {
        vec4 world = uOrientation * uPart * vec4(aPosition, 1.0);
        vWorld = world.xyz;
        gl_Position = uViewProjection * world;
      }
    `);
    const fragment = compile(gl.FRAGMENT_SHADER, `
      #extension GL_OES_standard_derivatives : enable
      precision mediump float;
      varying vec3 vWorld;
      uniform vec3 uEye;
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform vec2 uDirection;
      uniform bool uCutaway;

      void main() {
        if (uCutaway) {
          float front = dot(vWorld.xy, uDirection);
          float side = abs(dot(vWorld.xy, vec2(-uDirection.y, uDirection.x)));
          if (front > 0.008 && side < 1.4 * front) discard;
        }
        vec3 normal = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
        vec3 eye = normalize(uEye - vWorld);
        if (dot(normal, eye) < 0.0) normal = -normal;
        vec3 key = normalize(vec3(-0.38, -0.66, 1.0));
        vec3 fill = normalize(vec3(0.74, 0.44, 0.55));
        float light = 0.46 + 0.47 * max(dot(normal, key), 0.0) + 0.16 * max(dot(normal, fill), 0.0);
        float gloss = 0.19 * pow(max(dot(normal, normalize(eye + key)), 0.0), 22.0);
        gl_FragColor = vec4(uColor * light + gloss, uOpacity);
      }
    `);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    const uniforms = Object.fromEntries(
      ['uPart', 'uOrientation', 'uViewProjection', 'uEye', 'uColor', 'uOpacity', 'uDirection', 'uCutaway']
        .map((name) => [name, gl.getUniformLocation(program, name)])
    );
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0.062, 0.091, 0.128, 1);
    gl.uniformMatrix4fv(uniforms.uOrientation, false, new Float32Array(data.rotation));

    function decode(base64) {
      return Uint8Array.from(atob(base64), char => char.charCodeAt(0)).buffer;
    }
    function rgb(hex) {
      return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255);
    }
    function buffer(target, values) {
      const result = gl.createBuffer();
      gl.bindBuffer(target, result);
      gl.bufferData(target, values, gl.STATIC_DRAW);
      return result;
    }

    if (data.meshes.some(mesh => mesh[3]) && !gl.getExtension('OES_element_index_uint')) {
      showError();
      return;
    }
    const meshes = data.meshes.map(([offset, packedVertices, packedFaces, wide, color]) => {
      const quantized = new Uint16Array(decode(packedVertices));
      const vertices = Float32Array.from(quantized, (value, index) => (value / 100 - offset[index % 3]) / 1000);
      const indices = wide ? new Uint32Array(decode(packedFaces)) : new Uint16Array(decode(packedFaces));
      return {
        vertices: buffer(gl.ARRAY_BUFFER, vertices), indices: buffer(gl.ELEMENT_ARRAY_BUFFER, indices),
        count: indices.length, indexType: wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, color: rgb(color)
      };
    });
    const motions = data.motions.map(motion => new Float32Array(decode(motion)));
    const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const model = new Float32Array(identity);
    const target = [0, 0, 0.031];
    const defaults = { azimuth: -0.72, elevation: 0.58, radius: 0.31 };
    const highlight = rgb('#ffac64');
    const stepDuration = 2400;
    const stepHold = 400;
    let view = { ...defaults };
    let stage = 1;
    let fraction = 1;
    let playing = false;
    let inView = !canObserve;
    let autoplayPending = !reducedMotion?.matches;
    let started;
    let pointer;
    let cutaway = true;

    const clamp = (number, min, max) => Math.max(min, Math.min(max, number));
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const normalize = (v) => v.map(value => value / Math.hypot(...v));

    function glide(motion, fractionValue) {
      const sample = clamp(fractionValue, 0, 1);
      let upper = 8;
      while (upper + 8 < motion.length && motion[upper] < sample) upper += 8;
      const lower = upper - 8;
      const width = motion[upper] - motion[lower];
      const t = width > 0 ? clamp((sample - motion[lower]) / width, 0, 1) : 0;
      const a = 1 - t;
      const cos = motion[lower + 1] * motion[upper + 1] + motion[lower + 2] * motion[upper + 2] +
        motion[lower + 3] * motion[upper + 3] + motion[lower + 4] * motion[upper + 4];
      const b = cos < 0 ? -t : t;
      return [
        a * motion[lower + 1] + b * motion[upper + 1],
        a * motion[lower + 2] + b * motion[upper + 2],
        a * motion[lower + 3] + b * motion[upper + 3],
        a * motion[lower + 4] + b * motion[upper + 4],
        (a * motion[lower + 5] + t * motion[upper + 5]) / 1000,
        (a * motion[lower + 6] + t * motion[upper + 6]) / 1000,
        (a * motion[lower + 7] + t * motion[upper + 7]) / 1000
      ];
    }

    function getPlacement(moves) {
      let current;
      for (const [step, start, end, index] of moves) {
        if (step !== stage) continue;
        if (fraction < start && current) break;
        current = [start, end, index];
        if (fraction <= end) break;
      }
      if (!current) return identity;
      const [start, end, index] = current;
      let [x, y, z, w, tx, ty, tz] = glide(motions[index], (fraction - start) / Math.max(end - start, 0.000001));
      const inverse = 1 / Math.hypot(x, y, z, w);
      x *= inverse;
      y *= inverse;
      z *= inverse;
      w *= inverse;
      model[0] = 1 - 2 * (y * y + z * z);
      model[1] = 2 * (x * y + w * z);
      model[2] = 2 * (x * z - w * y);
      model[4] = 2 * (x * y - w * z);
      model[5] = 1 - 2 * (x * x + z * z);
      model[6] = 2 * (y * z + w * x);
      model[8] = 2 * (x * z + w * y);
      model[9] = 2 * (y * z - w * x);
      model[10] = 1 - 2 * (x * x + y * y);
      model[12] = tx;
      model[13] = ty;
      model[14] = tz;
      return model;
    }

    function multiply(a, b) {
      const out = new Float32Array(16);
      for (let column = 0; column < 16; column += 4) {
        for (let row = 0; row < 4; row += 1) {
          out[column + row] = a[row] * b[column] + a[row + 4] * b[column + 1] +
            a[row + 8] * b[column + 2] + a[row + 12] * b[column + 3];
        }
      }
      return out;
    }

    function viewProjection(eye, aspect) {
      const backward = normalize(eye.map((value, index) => value - target[index]));
      const right = normalize(cross([0, 0, 1], backward));
      const up = cross(backward, right);
      const camera = [right[0], up[0], backward[0], 0, right[1], up[1], backward[1], 0,
        right[2], up[2], backward[2], 0, -dot(right, eye), -dot(up, eye), -dot(backward, eye), 1];
      const scale = 1 / Math.tan(42 * Math.PI / 360);
      const near = 0.01;
      const far = 3;
      const projection = [scale / aspect, 0, 0, 0, 0, scale, 0, 0,
        0, 0, (near + far) / (near - far), -1, 0, 0, 2 * near * far / (near - far), 0];
      return multiply(projection, camera);
    }

    function drawMesh(index, placement, opacity = 1, active = false) {
      const mesh = meshes[index];
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
      gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
      gl.uniformMatrix4fv(uniforms.uPart, false, placement);
      gl.uniform3fv(uniforms.uColor, active ? mesh.color.map((value, channel) => 0.36 * value + 0.64 * highlight[channel]) : mesh.color);
      gl.uniform1f(uniforms.uOpacity, opacity);
      gl.uniform1i(uniforms.uCutaway, cutaway && index < 2 ? 1 : 0);
      gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
    }

    function draw(timestamp) {
      request = 0;
      if (unavailable || gl.isContextLost()) return;
      if (playing && inView && !document.hidden) {
        if (started === undefined) started = timestamp - fraction * stepDuration;
        const elapsed = timestamp - started;
        fraction = clamp(elapsed / stepDuration, 0, 1);
        updateScrubber();
        if (fraction === 1 && stage === data.stages.length) setPlaying(false);
        else if (elapsed >= stepDuration + stepHold) setStage(stage + 1, 0);
      }

      if (canvas.clientWidth < 2 || canvas.clientHeight < 2) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.75);
      const width = Math.round(canvas.clientWidth * ratio);
      const height = Math.round(canvas.clientHeight * ratio);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const aspect = width / height;
      const radius = view.radius * Math.max(1, 0.92 / aspect);
      const orbitX = Math.cos(view.azimuth);
      const orbitY = Math.sin(view.azimuth);
      const flat = radius * Math.cos(view.elevation);
      const eye = [flat * orbitX, flat * orbitY, target[2] + radius * Math.sin(view.elevation)];

      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform3fv(uniforms.uEye, eye);
      gl.uniform2f(uniforms.uDirection, orbitX, orbitY);
      gl.uniformMatrix4fv(uniforms.uViewProjection, false, viewProjection(eye, aspect));
      drawMesh(0, identity);

      const translucent = [];
      for (const [index, first, opacity, moves, fade, gone] of data.parts) {
        if (first > stage || (gone && (gone[0] < stage || (gone[0] === stage && fraction >= gone[1])))) continue;
        const multiplier = fade?.[0] === stage ? clamp((fraction - fade[1]) / Math.max(0.000001, fade[2] - fade[1]), 0, 1) : 1;
        const alpha = opacity * multiplier;
        if (alpha <= 0) continue;
        const active = first === stage || moves.some(move => move[0] === stage);
        const placement = getPlacement(moves);
        if (alpha < 1) translucent.push([index, new Float32Array(placement), alpha, active]);
        else drawMesh(index, placement, 1, active);
      }
      if (translucent.length) {
        gl.depthMask(false);
        for (const item of translucent) drawMesh(...item);
        gl.depthMask(true);
      }
      if (playing && inView && !document.hidden) schedule();
    }

    function schedule() {
      if (!request && !unavailable) request = requestAnimationFrame(draw);
    }

    function updateScrubber() {
      const progress = Math.round(fraction * 100);
      scrubber.value = progress;
      scrubber.setAttribute('aria-valuetext', progress + '% of step ' + stage);
    }

    function setPlaying(value) {
      playing = value;
      started = undefined;
      if (play) play.textContent = value ? 'Pause' : 'Play';
      schedule();
    }

    function setStage(number, progress = 1) {
      stage = clamp(number, 1, data.stages.length);
      fraction = progress;
      started = undefined;
      selection.value = stage;
      if (counter) counter.textContent = stage + ' / ' + data.stages.length;
      if (caption) caption.textContent = data.stages[stage - 1][1];
      if (previous) previous.disabled = stage === 1;
      if (next) next.disabled = stage === data.stages.length;
      updateScrubber();
      schedule();
    }

    function selectStage(number) {
      autoplayPending = false;
      setPlaying(false);
      setStage(number);
    }

    function refreshPlayback() {
      started = undefined;
      if (!inView || document.hidden || unavailable) return;
      if (autoplayPending && !reducedMotion?.matches) {
        autoplayPending = false;
        setStage(1, 0);
        setPlaying(true);
      } else if (playing) {
        schedule();
      }
    }

    function orbit(dx, dy) {
      view.azimuth += dx;
      view.elevation = clamp(view.elevation + dy, 0.05, 1.54);
      schedule();
    }

    function zoom(factor) {
      view.radius = clamp(view.radius * factor, 0.19, 0.78);
      schedule();
    }

    function resetCamera() {
      view = { ...defaults };
      schedule();
    }

    selection.replaceChildren(...data.stages.map(([title], index) => {
      const option = document.createElement('option');
      option.value = index + 1;
      option.textContent = (index + 1) + '. ' + title;
      return option;
    }));
    selection.addEventListener('change', () => selectStage(Number(selection.value)));
    scrubber.addEventListener('input', () => {
      autoplayPending = false;
      fraction = clamp(Number(scrubber.value) / 100, 0, 1);
      updateScrubber();
      setPlaying(false);
    });
    previous?.addEventListener('click', () => selectStage(stage - 1));
    next?.addEventListener('click', () => selectStage(stage + 1));
    play?.addEventListener('click', () => {
      autoplayPending = false;
      if (!playing && fraction >= 1) setStage(stage === data.stages.length ? 1 : stage, 0);
      setPlaying(!playing);
    });
    reset?.addEventListener('click', resetCamera);
    zoomIn?.addEventListener('click', () => zoom(0.86));
    zoomOut?.addEventListener('click', () => zoom(1.16));
    shell?.addEventListener('click', () => {
      cutaway = !cutaway;
      shell.setAttribute('aria-pressed', String(cutaway));
      schedule();
    });

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || pointer) return;
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (pointer?.id !== event.pointerId) return;
      orbit((pointer.x - event.clientX) * 0.01, (event.clientY - pointer.y) * 0.009);
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    });
    canvas.addEventListener('lostpointercapture', (event) => {
      if (pointer?.id === event.pointerId) pointer = undefined;
    });
    canvas.addEventListener('wheel', (event) => {
      if (document.activeElement !== canvas && !event.ctrlKey) return;
      event.preventDefault();
      zoom(Math.exp(clamp(event.deltaY, -120, 120) * 0.005));
    }, { passive: false });
    canvas.addEventListener('keydown', (event) => {
      const action = {
        ArrowLeft: () => orbit(-0.12, 0), ArrowRight: () => orbit(0.12, 0),
        ArrowUp: () => orbit(0, 0.12), ArrowDown: () => orbit(0, -0.12),
        '+': () => zoom(0.88), '=': () => zoom(0.88), '-': () => zoom(1.13), Home: resetCamera
      }[event.key];
      if (!action) return;
      event.preventDefault();
      action();
    });
    canvas.addEventListener('webglcontextlost', showError);
    new ResizeObserver(schedule).observe(canvas);
    setStage(1);
    if (canObserve) {
      new IntersectionObserver(([entry]) => {
        const visible = entry.isIntersecting && entry.intersectionRatio >= visibleThreshold;
        if (visible === inView) return;
        inView = visible;
        refreshPlayback();
      }, { threshold: visibleThreshold }).observe(canvas.closest('.assembly-panel') || canvas);
    }
    document.addEventListener('visibilitychange', refreshPlayback);
    refreshPlayback();
  } catch (error) {
    console.error('Could not draw the assembly explorer.', error);
    showError();
  }
})();
