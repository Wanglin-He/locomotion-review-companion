(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const canvas = byId('hardware-canvas');
  if (!canvas) return;

  const status = byId('hardware-status');
  const choices = Array.from(byId('hardware-choice')?.querySelectorAll('button[data-model]') || []);
  const zoomIn = byId('hardware-zoom-in');
  const zoomOut = byId('hardware-zoom-out');
  const resetButton = byId('hardware-reset');
  const playButton = byId('hardware-assembly-play');
  const assemblyStep = byId('hardware-assembly-step');
  const controls = [...choices, zoomIn, zoomOut, resetButton, playButton].filter(Boolean);
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const canObserve = typeof IntersectionObserver === 'function';

  function showError(message) {
    if (status) {
      status.textContent = message || 'The hardware viewer requires WebGL.';
      status.hidden = false;
    }
    controls.forEach(control => { control.disabled = true; });
  }

  const data = window.hardwareCadData;
  if (!data?.meshes?.length || !Object.keys(data.models || {}).length) {
    showError('The hardware models could not be loaded.');
    return;
  }

  // Part runs [leg, count] and world-space dock normals from the original CAD
  // assembly bench. Leg -1 is the shell. A leg can occupy multiple runs.
  const assemblies = {
    4332: {
      runs: [[-1, 2], [0, 27], [1, 21], [2, 21], [3, 15]],
      normals: [
        [0.2450915495, 0.9633586393, 0.1089236696],
        [0.8724181195, 0.1756245771, -0.4561104406],
        [0.4575609276, -0.8686206825, -0.1900794801],
        [-0.5794491057, -0.5592508354, -0.5928543704]
      ]
    },
    3333: {
      runs: [[-1, 2], [0, 5], [1, 5], [2, 5], [3, 5], [0, 14], [1, 14], [2, 14], [3, 14]],
      normals: [
        [-0.3792099683, -0.9082991491, -0.1766112203],
        [-0.9719207106, 0.0816932022, -0.2206703887],
        [-0.2132515055, 0.9521785078, -0.2188012474],
        [0.8483410659, 0.5001782727, -0.1735892642]
      ]
    }
  };

  try {
    const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
    if (!gl || !gl.getExtension('OES_standard_derivatives')) {
      showError();
      return;
    }

    const vertexSource = `
      attribute vec3 aPosition;
      uniform mat4 uModel;
      uniform mat4 uViewProjection;
      varying vec3 vPosition;

      void main() {
        vec4 position = uModel * vec4(aPosition, 1.0);
        vPosition = position.xyz;
        gl_Position = uViewProjection * position;
      }`;

    const fragmentSource = `
      #extension GL_OES_standard_derivatives : enable
      precision mediump float;
      varying vec3 vPosition;
      uniform vec3 uColor;
      uniform vec3 uEye;
      uniform vec3 uTarget;
      uniform bool uFloor;

      void main() {
        vec3 view = normalize(uEye - vPosition);
        if (uFloor) {
          vec2 grid = vPosition.xy / 0.10;
          vec2 width = max(fwidth(grid), vec2(0.001));
          vec2 distanceToLine = abs(fract(grid - 0.5) - 0.5) / width;
          float line = 1.0 - min(min(distanceToLine.x, distanceToLine.y), 1.0);
          vec2 offset = vPosition.xy - uTarget.xy;
          float visibility = 1.0 - smoothstep(0.3, 1.65, length(offset));
          float shadow = 0.22 * (1.0 - smoothstep(0.02, 0.32, length(offset * vec2(0.83, 1.12))));
          vec3 ground = uColor * (1.0 - shadow) + vec3(0.075, 0.105, 0.135) * line * visibility;
          gl_FragColor = vec4(ground, 1.0);
          return;
        }

        vec3 normal = normalize(cross(dFdx(vPosition), dFdy(vPosition)));
        if (dot(normal, view) < 0.0) normal = -normal;
        vec3 key = normalize(vec3(-0.35, -0.55, 1.0));
        vec3 fill = normalize(vec3(0.65, 0.4, 0.2));
        float light = 0.48 + 0.41 * max(dot(normal, key), 0.0) + 0.15 * max(dot(normal, fill), 0.0);
        float highlight = 0.24 * pow(max(dot(normal, normalize(key + view)), 0.0), 25.0);
        gl_FragColor = vec4(uColor * light + vec3(highlight), 1.0);
      }`;

    function compile(kind, source) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }

    const program = gl.createProgram();
    const vs = compile(gl.VERTEX_SHADER, vertexSource);
    const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    const attribute = gl.getAttribLocation(program, 'aPosition');
    const uniforms = Object.fromEntries(['uModel', 'uViewProjection', 'uColor', 'uEye', 'uTarget', 'uFloor'].map(
      name => [name, gl.getUniformLocation(program, name)]
    ));
    gl.enableVertexAttribArray(attribute);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.055, 0.075, 0.104, 1);

    function readBase64(value) {
      return Uint8Array.from(atob(value), char => char.charCodeAt(0)).buffer;
    }

    function rgb(hex) {
      return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255);
    }

    function makeMesh(positions, indices, color, indexType = gl.UNSIGNED_SHORT) {
      const verts = gl.createBuffer();
      const faces = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, verts);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, faces);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      return { verts, faces, count: indices.length, color, indexType };
    }

    const uintIndices = data.meshes.some(mesh => mesh[4]);
    if (uintIndices && !gl.getExtension('OES_element_index_uint')) {
      showError();
      return;
    }
    function include(bounds, x, y, z) {
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.min(bounds[2], z);
      bounds[3] = Math.max(bounds[3], x);
      bounds[4] = Math.max(bounds[4], y);
      bounds[5] = Math.max(bounds[5], z);
    }

    const emptyBounds = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const meshes = data.meshes.map(([min, step, vertices, faces, wide, hex]) => {
      const quantized = new Uint16Array(readBase64(vertices));
      const positions = Float32Array.from(quantized, (coordinate, index) => (min[index % 3] + coordinate * step) / 1000);
      const packed = readBase64(faces);
      const indices = wide ? new Uint32Array(packed) : new Uint16Array(packed);
      return { ...makeMesh(positions, indices, rgb(hex), wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT), positions };
    });

    const separation = 0.085;
    const models = new Map();
    for (const [key, { placements }] of Object.entries(data.models)) {
      const bounds = emptyBounds();
      const assembly = assemblies[key];
      const partLegs = assembly?.runs.flatMap(([leg, count]) => Array(count).fill(leg));
      const normals = partLegs?.length === placements.length ? assembly.normals : [];
      const legFloor = normals.map(() => Infinity);
      const parts = placements.map(([index, placement], partIndex) => {
        const mesh = meshes[index];
        const m = new Float32Array(placement);
        const leg = normals.length ? partLegs[partIndex] : -1;
        const { positions } = mesh;
        for (let i = 0; i < positions.length; i += 3) {
          const x = positions[i];
          const y = positions[i + 1];
          const z = positions[i + 2];
          const worldZ = m[2] * x + m[6] * y + m[10] * z + m[14];
          include(bounds,
            m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            worldZ);
          if (leg >= 0) legFloor[leg] = Math.min(legFloor[leg], worldZ);
        }
        return { mesh, placement: m, leg };
      });
      if (!bounds.every(Number.isFinite)) throw new Error('Invalid CAD dimensions');

      const target = [0, 1, 2].map(axis => (bounds[axis] + bounds[axis + 3]) / 2);
      const span = Math.hypot(...target.map((_, axis) => bounds[axis + 3] - bounds[axis]));
      const floor = bounds[2] - 0.002;
      const lift = normals.length ? 0.012 + Math.max(0, ...normals.map((normal, leg) =>
        floor - legFloor[leg] - Math.min(0, normal[2]) * separation
      )) : 0;
      models.set(key, { parts, target, radius: span * 1.05, floor, normals, lift });
    }
    for (const mesh of meshes) delete mesh.positions;

    const ground = makeMesh(
      new Float32Array([-4, -4, 0, 4, -4, 0, 4, 4, 0, -4, 4, 0]),
      new Uint16Array([0, 1, 2, 0, 2, 3]), rgb('#192637')
    );
    const groundTransform = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const movingTransform = new Float32Array(16);
    const defaults = { azimuth: -0.85, elevation: 0.52, magnification: 1 };
    const initialHold = 600;
    const dockingTime = 900;
    const gap = 140;
    const legInterval = dockingTime + gap;
    const dockingEnd = initialHold + 3 * legInterval + dockingTime;
    const settleTime = 650;
    const duration = dockingEnd + settleTime;
    let view = { ...defaults };
    let activeModel;
    let redrawPending = false;
    let pointer = null;
    let playing = false;
    let elapsed = duration;
    let lastFrame;
    let inView = !canObserve;

    function isAdvancing() {
      return playing && inView && !document.hidden;
    }

    function ease(value) {
      const t = Math.max(0, Math.min(1, value));
      return t * t * (3 - 2 * t);
    }

    function updatePlayback() {
      if (playButton) {
        const label = playing ? 'Pause assembly' : elapsed === duration ? 'Replay assembly' : 'Play assembly';
        if (playButton.textContent !== label) playButton.textContent = label;
      }
      if (assemblyStep) {
        let label = 'Legs aligned';
        if (elapsed === duration) label = 'Assembly complete';
        else if (elapsed >= dockingEnd) label = 'Setting down';
        else if (elapsed >= initialHold) label = 'Docking leg ' + (Math.floor((elapsed - initialHold) / legInterval) + 1) + ' of 4';
        if (assemblyStep.textContent !== label) assemblyStep.textContent = label;
      }
    }

    function dot(a, b) {
      return a.reduce((sum, value, axis) => sum + value * b[axis], 0);
    }
    function cross(a, b) {
      return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    }
    function unit(v) {
      const length = Math.hypot(...v);
      return v.map(value => value / length);
    }
    function multiply(a, b) {
      const result = new Float32Array(16);
      for (let col = 0; col < 4; col += 1) {
        for (let row = 0; row < 4; row += 1) {
          for (let term = 0; term < 4; term += 1) result[col * 4 + row] += a[term * 4 + row] * b[col * 4 + term];
        }
      }
      return result;
    }
    function perspective(aspect) {
      const halfY = Math.tan(38 * Math.PI / 360);
      const scale = 1 / halfY;
      const near = 0.018;
      const far = 10;
      return [scale / aspect, 0, 0, 0, 0, scale, 0, 0, 0, 0, (near + far) / (near - far), -1,
        0, 0, 2 * near * far / (near - far), 0];
    }
    function lookAt(eye, target) {
      const z = unit(eye.map((value, axis) => value - target[axis]));
      const x = unit(cross([0, 0, 1], z));
      const y = cross(z, x);
      return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
    }

    function draw(mesh, matrix) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.verts);
      gl.vertexAttribPointer(attribute, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.faces);
      gl.uniformMatrix4fv(uniforms.uModel, false, matrix);
      gl.uniform3fv(uniforms.uColor, mesh.color);
      gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
    }

    function redraw(timestamp) {
      redrawPending = false;
      if (!activeModel || canvas.clientWidth < 2 || canvas.clientHeight < 2 || gl.isContextLost()) return;
      if (isAdvancing() && lastFrame !== undefined) {
        elapsed = Math.min(duration, elapsed + timestamp - lastFrame);
        if (elapsed === duration) playing = false;
      }
      lastFrame = isAdvancing() ? timestamp : undefined;
      updatePlayback();
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(canvas.clientWidth * density);
      const height = Math.round(canvas.clientHeight * density);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const aspect = width / height;
      const { azimuth, elevation, magnification } = view;
      const { parts, target: center, floor, radius, normals, lift } = models.get(activeModel);
      const offsets = normals.map((_, leg) => separation * (1 - ease((elapsed - initialHold - leg * legInterval) / dockingTime)));
      const raise = lift * (1 - ease((elapsed - dockingEnd) / settleTime));
      const target = [center[0], center[1], center[2] + raise];
      const fittingRadius = (radius + 1.6 * Math.max(0, ...offsets)) * magnification * Math.max(1, 1.05 / aspect);
      const horizontal = fittingRadius * Math.cos(elevation);
      const eye = [
        target[0] + horizontal * Math.cos(azimuth),
        target[1] + horizontal * Math.sin(azimuth),
        target[2] + fittingRadius * Math.sin(elevation)
      ];

      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform3fv(uniforms.uEye, eye);
      gl.uniform3fv(uniforms.uTarget, target);
      gl.uniformMatrix4fv(uniforms.uViewProjection, false, multiply(perspective(aspect), lookAt(eye, target)));
      gl.uniform1i(uniforms.uFloor, 1);
      groundTransform[14] = floor;
      draw(ground, groundTransform);
      gl.uniform1i(uniforms.uFloor, 0);
      for (const { mesh, placement, leg } of parts) {
        const offset = offsets[leg] || 0;
        if (!offset && !raise) {
          draw(mesh, placement);
          continue;
        }
        movingTransform.set(placement);
        movingTransform[14] += raise;
        if (offset) {
          const [x, y, z] = normals[leg];
          movingTransform[12] += x * offset;
          movingTransform[13] += y * offset;
          movingTransform[14] += z * offset;
        }
        draw(mesh, movingTransform);
      }
      if (isAdvancing()) schedule();
    }

    function schedule() {
      if (redrawPending) return;
      redrawPending = true;
      requestAnimationFrame(redraw);
    }
    function orbit(azimuth, elevation) {
      view.azimuth += azimuth;
      view.elevation = Math.max(0.12, Math.min(1.49, view.elevation + elevation));
      schedule();
    }
    function zoom(factor) {
      view.magnification = Math.max(0.49, Math.min(2, view.magnification * factor));
      schedule();
    }
    function reset() {
      view = { ...defaults };
      schedule();
    }
    function togglePlayback() {
      if (!models.get(activeModel).normals.length) return;
      if (!playing && elapsed === duration) elapsed = 0;
      playing = !playing;
      lastFrame = undefined;
      updatePlayback();
      schedule();
    }
    function selectModel(key) {
      if (!models.has(key) || activeModel === key) return;
      activeModel = key;
      const canPlay = models.get(key).normals.length > 0;
      if (playButton) playButton.disabled = !canPlay;
      playing = canPlay && !reducedMotion?.matches;
      elapsed = playing ? 0 : duration;
      lastFrame = undefined;
      for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.model === key));
      canvas.setAttribute('aria-label', 'Interactive CAD model (' + [...key].join(', ') + ')');
      updatePlayback();
      schedule();
    }
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || pointer) return;
      canvas.focus({ preventScroll: true });
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add('is-orbiting');
    });
    canvas.addEventListener('pointermove', event => {
      if (pointer?.id !== event.pointerId) return;
      orbit((pointer.x - event.clientX) * 0.012, (event.clientY - pointer.y) * 0.009);
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    });
    canvas.addEventListener('lostpointercapture', event => {
      if (pointer?.id !== event.pointerId) return;
      pointer = null;
      canvas.classList.remove('is-orbiting');
    });
    canvas.addEventListener('wheel', event => {
      if (!canvas.matches(':focus') && !event.ctrlKey) return;
      event.preventDefault();
      const multiplier = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      zoom(Math.exp(Math.max(-160, Math.min(160, event.deltaY * multiplier)) * 0.002));
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
      const actions = {
        ArrowLeft: () => orbit(-0.16, 0), ArrowRight: () => orbit(0.16, 0),
        ArrowUp: () => orbit(0, 0.12), ArrowDown: () => orbit(0, -0.12),
        '+': () => zoom(0.86), '=': () => zoom(0.86), '-': () => zoom(1.16),
        Home: reset, '0': reset
      };
      if (!Object.hasOwn(actions, event.key)) return;
      event.preventDefault();
      actions[event.key]();
    });
    resetButton?.addEventListener('click', reset);
    zoomIn?.addEventListener('click', () => zoom(0.86));
    zoomOut?.addEventListener('click', () => zoom(1.16));
    playButton?.addEventListener('click', togglePlayback);
    for (const choice of choices) choice.addEventListener('click', () => selectModel(choice.dataset.model));
    canvas.addEventListener('webglcontextlost', () => showError('The hardware viewer lost its graphics context. Reload to restore the models.'));
    new ResizeObserver(schedule).observe(canvas);
    function refreshPlayback() {
      lastFrame = undefined;
      if (isAdvancing()) schedule();
    }
    if (canObserve) {
      new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting && entry.intersectionRatio >= 0.2;
        refreshPlayback();
      }, { threshold: 0.2 }).observe(canvas);
    }
    document.addEventListener('visibilitychange', refreshPlayback);

    const initial = choices.find(choice => choice.getAttribute('aria-pressed') === 'true' && models.has(choice.dataset.model));
    selectModel(initial?.dataset.model || (models.has('4332') ? '4332' : models.keys().next().value));
  } catch {
    showError('The interactive hardware models could not be rendered.');
  }
})();
