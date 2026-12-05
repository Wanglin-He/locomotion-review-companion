import './assets/motion/model.js';

export function createMotionPlayer(player) {
  const byId = id => document.getElementById(id);
  const canvas = byId('motion-canvas');
  const data = window.icosMotionData;
  const champions = window.icosChampionReplays ?? [];
  const joints = byId('motion-joints');
  const resultValue = byId('motion-distance');
  const forwardStat = byId('motion-forward-stat');
  const forwardValue = byId('motion-forward');
  const replayAudit = byId('motion-replay-audit');
  const status = byId('motion-status');
  const playButton = byId('motion-play');
  const time = byId('motion-time');
  const scrubber = byId('motion-scrub');
  const speedGroup = byId('motion-speed');
  const speedButtons = Array.from(speedGroup?.querySelectorAll('button[data-speed]') || []);
  const zoomIn = byId('motion-zoom-in');
  const zoomOut = byId('motion-zoom-out');
  const resetButton = byId('motion-reset');
  const overviewButton = byId('motion-overview');
  const controls = [playButton, scrubber, overviewButton, zoomIn, zoomOut, resetButton, ...speedButtons].filter(Boolean);

  function showStatus(message) {
    player.classList.toggle('is-loading', Boolean(message));
    controls.forEach(control => { control.disabled = Boolean(message); });
    status.textContent = message;
    status.hidden = !message;
  }

  if (!canvas || !data?.meshes?.length || !champions.length) {
    throw new Error('No champion replays are available.');
  }

  try {
    const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
    if (!gl || !gl.getExtension('OES_standard_derivatives')) {
      throw new Error('The interactive replay requires WebGL.');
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
      uniform vec2 uTarget;
      uniform float uGridSpacing;
      uniform bool uFloor;
      uniform bool uFlat;

      void main() {
        if (uFlat) {
          gl_FragColor = vec4(uColor, 1.0);
          return;
        }
        if (uFloor) {
          vec2 grid = vPosition.xy / uGridSpacing;
          vec2 width = max(fwidth(grid), vec2(0.001));
          vec2 distanceToLine = abs(fract(grid - 0.5) - 0.5) / width;
          float line = 1.0 - min(min(distanceToLine.x, distanceToLine.y), 1.0);
          vec2 relative = vPosition.xy - uTarget;
          float range = length(relative);
          float visibility = 1.0 - smoothstep(3.5, 27.0, range / uGridSpacing);
          float shadow = 0.25 * (1.0 - smoothstep(0.03, 0.37, length(relative * vec2(0.83, 1.12))));
          vec3 ground = uColor * (1.0 - shadow) + vec3(0.075, 0.105, 0.135) * line * visibility;
          gl_FragColor = vec4(ground, 1.0);
          return;
        }

        vec3 view = normalize(uEye - vPosition);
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
    const uniforms = Object.fromEntries(['uModel', 'uViewProjection', 'uColor', 'uEye', 'uTarget', 'uGridSpacing', 'uFloor', 'uFlat'].map(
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

    function makeMesh(positions, indices, color, indexType = gl.UNSIGNED_SHORT, usage = gl.STATIC_DRAW) {
      const verts = gl.createBuffer();
      const faces = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, verts);
      gl.bufferData(gl.ARRAY_BUFFER, positions, usage);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, faces);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      return { verts, faces, count: indices.length, color, indexType };
    }

    const uintIndices = data.meshes.some(mesh => mesh[4]);
    if (uintIndices && !gl.getExtension('OES_element_index_uint')) {
      throw new Error('The interactive replay requires WebGL index support.');
    }
    const meshes = data.meshes.map(([min, step, vertices, faces, wide, hex]) => {
      const quantized = new Uint16Array(readBase64(vertices));
      const positions = Float32Array.from(quantized, (coordinate, index) => (min[index % 3] + coordinate * step) / 1000);
      const packed = readBase64(faces);
      const indices = wide ? new Uint32Array(packed) : new Uint16Array(packed);
      return makeMesh(positions, indices, rgb(hex), wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT);
    });
    const clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
    const tracks = [];
    function readParts(placements) {
      const parts = placements.map(([mesh, body, matrix]) => ({
        mesh: meshes[mesh],
        body,
        local: matrix ? new Float32Array(matrix) : null,
        world: new Float32Array(16)
      }));
      if (!parts.length || parts.some(part => !part.mesh || !Number.isInteger(part.body) || part.body < 0)) {
        throw new Error('Invalid mesh placements');
      }
      return parts;
    }
    const ground = makeMesh(
      new Float32Array([-24, -24, -0.002, 24, -24, -0.002, 24, 24, -0.002, -24, 24, -0.002]),
      new Uint16Array([0, 1, 2, 0, 2, 3]), rgb('#192637')
    );
    const groundPlacement = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const routePlacement = new Float32Array(groundPlacement);
    const markerPlacement = new Float32Array(groundPlacement);
    const plannedColor = rgb('#617b91');
    const traveledColor = rgb('#68e2c4');
    const trailHeadVertices = new Float32Array(12);
    const trailHead = makeMesh(trailHeadVertices, new Uint16Array([0, 1, 2, 2, 1, 3]), traveledColor, gl.UNSIGNED_SHORT, gl.DYNAMIC_DRAW);
    const startMarker = makeMarker(16, '#c4e3f6');
    const finishMarker = makeMarker(4, '#ffdb89');
    const target = [0, 0, 0.105];
    const defaults = { azimuth: -0.85, elevation: 0.48, radius: 1.12 };
    let view = { ...defaults };
    let followView = view;
    let overview = false;
    let track;
    let selectionRequest = 0;
    let playhead = 0;
    let speed = 1;
    let playing = false;
    let scrubbing = false;
    let previousTime;
    let lastReadout = -1;
    let pending = 0;
    let unavailable = false;
    let activePointer = null;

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
    function multiply(a, b, result = new Float32Array(16)) {
      for (let column = 0; column < 16; column += 4) {
        for (let row = 0; row < 4; row += 1) {
          result[column + row] = a[row] * b[column] + a[4 + row] * b[column + 1] +
            a[8 + row] * b[column + 2] + a[12 + row] * b[column + 3];
        }
      }
      return result;
    }
    function perspective(aspect) {
      const scale = 1 / Math.tan(39 * Math.PI / 360);
      const near = 0.018;
      const far = 38;
      return [
        scale / aspect, 0, 0, 0, 0, scale, 0, 0, 0, 0, (near + far) / (near - far), -1,
        0, 0, 2 * near * far / (near - far), 0
      ];
    }
    function lookAt(eye) {
      const z = unit(eye.map((value, axis) => value - target[axis]));
      const x = unit(cross([0, 0, 1], z));
      const y = cross(z, x);
      return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
    }

    function makeMarker(sides, color) {
      const vertices = [0, 0, 0];
      const faces = [];
      for (let i = 0; i < sides; i += 1) {
        const angle = i * 2 * Math.PI / sides;
        vertices.push(Math.cos(angle), Math.sin(angle), 0);
        faces.push(0, i + 1, (i + 1) % sides + 1);
      }
      return makeMesh(new Float32Array(vertices), new Uint16Array(faces), rgb(color));
    }

    function readRoute(samples, stride, frameCount, rootIndex) {
      const points = new Float32Array(frameCount * 2);
      const distance = new Float64Array(frameCount);
      const indices = new Uint16Array((frameCount - 1) * 6);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let frame = 0; frame < frameCount; frame += 1) {
        const sample = frame * stride + rootIndex * 7;
        const x = samples[sample];
        const y = samples[sample + 1];
        const point = frame * 2;
        points[point] = x;
        points[point + 1] = y;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        if (frame === 0) continue;
        distance[frame] = distance[frame - 1] + Math.hypot(x - points[point - 2], y - points[point - 1]);
        indices.set([point - 2, point - 1, point, point, point - 1, point + 1], (frame - 1) * 6);
      }
      function makeRibbon(halfWidth) {
        const vertices = new Float32Array(frameCount * 6);
        for (let frame = 0; frame < frameCount; frame += 1) {
          const point = frame * 2;
          const before = Math.max(0, frame - 4) * 2;
          const after = Math.min(frameCount - 1, frame + 4) * 2;
          const dx = points[after] - points[before];
          const dy = points[after + 1] - points[before + 1];
          const length = Math.hypot(dx, dy) || 1;
          const ox = -halfWidth * dy / length;
          const oy = halfWidth * dx / length;
          vertices.set([
            points[point] - ox, points[point + 1] - oy, 0,
            points[point] + ox, points[point + 1] + oy, 0
          ], frame * 6);
        }
        return { mesh: makeMesh(vertices, indices, plannedColor), vertices };
      }
      return {
        points, distance, followRibbon: makeRibbon(0.019), overviewRibbon: makeRibbon(0.038),
        center: [(minX + maxX) / 2, (minY + maxY) / 2],
        radius: Math.hypot(maxX - minX, maxY - minY) / 2
      };
    }

    function readTrack(index, payload) {
      if (tracks[index]) return tracks[index];
      const { dt, frames, bodyCount, rootIndex, placements,
        forwardDistance, evaluationForwardDistance, replayMeanForwardDistance } = payload;
      const parts = readParts(placements);
      const samples = new Float32Array(readBase64(frames));
      const stride = bodyCount * 7;
      const frameCount = samples.length / stride;
      if (!Number.isFinite(dt) || dt <= 0 || !Number.isInteger(bodyCount) || bodyCount <= 0 ||
        !Number.isInteger(rootIndex) || rootIndex < 0 || rootIndex >= bodyCount ||
        !Number.isInteger(frameCount) || frameCount < 2 || frameCount > 32768 || parts.some(part => part.body >= bodyCount)) {
        throw new Error('Motion frame format does not match the model');
      }
      const bodyMatrices = Array.from({ length: bodyCount }, () => new Float32Array(16));
      const route = readRoute(samples, stride, frameCount, rootIndex);
      tracks[index] = { dt, samples, stride, frameCount, rootIndex, bodyMatrices, parts, route,
        forwardDistance, evaluationForwardDistance, replayMeanForwardDistance, duration: (frameCount - 1) * dt };
      return tracks[index];
    }

    function poseMatrix(samples, a, b, ratio, matrix) {
      // Linear translation and shortest-arc normalized quaternion interpolation.
      // The source sample interval is short enough for nlerp between solver poses.
      const first = samples[a + 3] * samples[b + 3] + samples[a + 4] * samples[b + 4] +
        samples[a + 5] * samples[b + 5] + samples[a + 6] * samples[b + 6];
      const signed = first < 0 ? -ratio : ratio;
      const rest = 1 - ratio;
      let w = rest * samples[a + 3] + signed * samples[b + 3];
      let x = rest * samples[a + 4] + signed * samples[b + 4];
      let y = rest * samples[a + 5] + signed * samples[b + 5];
      let z = rest * samples[a + 6] + signed * samples[b + 6];
      const inverse = 1 / (Math.hypot(w, x, y, z) || 1);
      w *= inverse;
      x *= inverse;
      y *= inverse;
      z *= inverse;

      matrix[0] = 1 - 2 * (y * y + z * z);
      matrix[1] = 2 * (x * y + w * z);
      matrix[2] = 2 * (x * z - w * y);
      matrix[4] = 2 * (x * y - w * z);
      matrix[5] = 1 - 2 * (x * x + z * z);
      matrix[6] = 2 * (y * z + w * x);
      matrix[8] = 2 * (x * z + w * y);
      matrix[9] = 2 * (y * z - w * x);
      matrix[10] = 1 - 2 * (x * x + y * y);
      for (let axis = 0; axis < 3; axis += 1) {
        matrix[12 + axis] = rest * samples[a + axis] + ratio * samples[b + axis];
      }
      matrix[15] = 1;
    }

    function sampleMotion(left, ratio) {
      const right = Math.min(track.frameCount - 1, left + 1);
      const offsetA = left * track.stride;
      const offsetB = right * track.stride;
      track.bodyMatrices.forEach((matrix, body) => {
        poseMatrix(track.samples, offsetA + body * 7, offsetB + body * 7, ratio, matrix);
      });
    }

    function draw(mesh, matrix, count = mesh.count, color = mesh.color) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.verts);
      gl.vertexAttribPointer(attribute, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.faces);
      gl.uniformMatrix4fv(uniforms.uModel, false, matrix);
      gl.uniform3fv(uniforms.uColor, color);
      gl.drawElements(gl.TRIANGLES, count, mesh.indexType, 0);
    }

    function drawRoute(left, ratio) {
      const { points, followRibbon, overviewRibbon } = track.route;
      const { mesh, vertices } = overview ? overviewRibbon : followRibbon;
      gl.uniform1i(uniforms.uFlat, 1);
      routePlacement[14] = 0.004;
      draw(mesh, routePlacement);
      routePlacement[14] = 0.009;
      if (left > 0) draw(mesh, routePlacement, left * 6, traveledColor);
      if (ratio > 0) {
        const offset = left * 6;
        for (let component = 0; component < 6; component += 1) {
          const position = vertices[offset + component];
          trailHeadVertices[component] = position;
          trailHeadVertices[component + 6] = position + (vertices[offset + component + 6] - position) * ratio;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, trailHead.verts);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, trailHeadVertices);
        draw(trailHead, routePlacement);
      }
      markerPlacement[0] = markerPlacement[5] = overview ? 0.095 : 0.045;
      markerPlacement[12] = points[0];
      markerPlacement[13] = points[1];
      markerPlacement[14] = 0.015;
      draw(startMarker, markerPlacement);
      markerPlacement[12] = points[points.length - 2];
      markerPlacement[13] = points[points.length - 1];
      draw(finishMarker, markerPlacement);
      gl.uniform1i(uniforms.uFlat, 0);
    }

    function updateReadout(force = false) {
      if (!track) return;
      const renderedTime = Math.floor(playhead * 10);
      if (!force && renderedTime === lastReadout) return;
      lastReadout = renderedTime;
      if (time) time.textContent = playhead.toFixed(2) + ' s';
      if (scrubber) {
        scrubber.value = playhead;
        scrubber.setAttribute('aria-valuetext', playhead.toFixed(2) + ' seconds');
      }
      const { points, distance } = track.route;
      const sample = Math.min(track.frameCount - 1, playhead / track.dt);
      const frame = Math.floor(sample);
      const fraction = sample - frame;
      const next = Math.min(track.frameCount - 1, frame + 1);
      const x = points[frame * 2] + (points[next * 2] - points[frame * 2]) * fraction;
      const y = points[frame * 2 + 1] + (points[next * 2 + 1] - points[frame * 2 + 1]) * fraction;
      canvas.dispatchEvent(new CustomEvent('motionrouteprogress', { detail: {
        time: playhead, duration: track.duration, x, y, frame, fraction,
        cumulative: distance[frame] + (distance[next] - distance[frame]) * fraction,
        displacement: Math.hypot(x - points[0], y - points[1])
      } }));
    }

    function redraw(timestamp) {
      pending = 0;
      if (unavailable || !track || gl.isContextLost()) return;
      const advancing = playing && !scrubbing;
      if (advancing && previousTime !== undefined) {
        const elapsed = Math.max(0, (timestamp - previousTime) / 1000);
        playhead = (playhead + elapsed * speed) % track.duration;
      }
      previousTime = advancing ? timestamp : undefined;
      updateReadout();

      if (canvas.clientWidth >= 2 && canvas.clientHeight >= 2) {
        // Limit backing pixels on large displays while retaining CSS dimensions.
        const density = Math.min(window.devicePixelRatio || 1, 1.75, Math.sqrt(1800000 / (canvas.clientWidth * canvas.clientHeight)));
        const width = Math.round(canvas.clientWidth * density);
        const height = Math.round(canvas.clientHeight * density);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const aspect = width / height;
        const sample = Math.min(track.frameCount - 1, playhead / track.dt);
        const left = Math.floor(sample);
        const ratio = sample - left;
        sampleMotion(left, ratio);
        const root = track.bodyMatrices[track.rootIndex];
        target[0] = overview ? track.route.center[0] : root[12];
        target[1] = overview ? track.route.center[1] : root[13];
        target[2] = overview ? 0.05 : Math.max(0.10, root[14] * 0.72);
        const { azimuth, elevation, radius } = view;
        const halfFov = Math.atan(Math.tan(39 * Math.PI / 360) * Math.min(1, aspect));
        const fittingRadius = overview
          ? Math.min(31, radius * (track.route.radius * 1.10 + 0.22) / Math.sin(halfFov))
          : radius * Math.max(1, 1.04 / aspect);
        const horizontal = fittingRadius * Math.cos(elevation);
        const eye = [
          target[0] + horizontal * Math.cos(azimuth),
          target[1] + horizontal * Math.sin(azimuth),
          target[2] + fittingRadius * Math.sin(elevation)
        ];
        gl.viewport(0, 0, width, height);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform3fv(uniforms.uEye, eye);
        gl.uniform2f(uniforms.uTarget, root[12], root[13]);
        gl.uniform1f(uniforms.uGridSpacing, overview ? 0.50 : 0.10);
        gl.uniformMatrix4fv(uniforms.uViewProjection, false, multiply(perspective(aspect), lookAt(eye)));
        groundPlacement[12] = Math.floor(target[0]);
        groundPlacement[13] = Math.floor(target[1]);
        gl.uniform1i(uniforms.uFloor, 1);
        draw(ground, groundPlacement);
        gl.uniform1i(uniforms.uFloor, 0);
        drawRoute(left, ratio);
        for (const part of track.parts) {
          const parent = track.bodyMatrices[part.body];
          draw(part.mesh, part.local ? multiply(parent, part.local, part.world) : parent);
        }
      }
      if (advancing) schedule();
    }

    function schedule() {
      if (!pending && !unavailable && track) pending = requestAnimationFrame(redraw);
    }
    function setPlaying(next) {
      playing = next;
      previousTime = undefined;
      if (playButton) {
        playButton.textContent = playing ? 'Pause' : 'Play';
      }
      schedule();
    }
    function orbit(azimuth, elevation) {
      view.azimuth += azimuth;
      view.elevation = clamp(view.elevation + elevation, 0.07, 1.49);
      schedule();
    }
    function zoom(factor) {
      view.radius = overview ? clamp(view.radius * factor, 0.35, 2.2) : clamp(view.radius * factor, 0.43, 5);
      schedule();
    }
    function overviewDefaults() {
      const { points } = track.route;
      const angle = Math.atan2(points[points.length - 1] - points[1], points[points.length - 2] - points[0]);
      return { azimuth: angle - Math.PI / 2, elevation: 1.32, radius: 1 };
    }
    function reset() {
      view = overview ? overviewDefaults() : { ...defaults };
      schedule();
    }
    function toggleOverview() {
      if (!track) return;
      overview = !overview;
      if (overview) {
        followView = view;
        view = overviewDefaults();
      } else {
        view = followView;
      }
      overviewButton.setAttribute('aria-pressed', String(overview));
      schedule();
    }
    function setTrial(index, payload) {
      track = readTrack(index, payload);
      const trial = champions[index];
      playhead = 0;
      previousTime = undefined;
      if (joints) joints.textContent = '(' + trial.joints.join(', ') + ')';
      if (resultValue) resultValue.textContent = trial.result.toFixed(2) + ' m';
      const hasForward = Number.isFinite(track.forwardDistance);
      if (forwardStat) forwardStat.hidden = !hasForward;
      if (hasForward && forwardValue) forwardValue.textContent = track.forwardDistance.toFixed(2) + ' m';
      if (replayAudit) {
        const showAudit = trial.seed === 51 && hasForward &&
          Number.isFinite(track.replayMeanForwardDistance) && Number.isFinite(track.evaluationForwardDistance);
        replayAudit.hidden = !showAudit;
        replayAudit.textContent = showAudit
          ? 'The archived mean across 16 CPU replays was ' + track.replayMeanForwardDistance.toFixed(2) +
            ' m. The original evaluation averaged ' + track.evaluationForwardDistance.toFixed(2) +
            ' m. The cause of the gap remains unresolved.'
          : '';
      }
      if (scrubber) {
        scrubber.max = track.duration.toFixed(4);
        scrubber.step = '0.01';
      }
      if (overview) view = overviewDefaults();
      canvas.dispatchEvent(new CustomEvent('motionroutechange', { detail: {
        points: track.route.points, distance: track.route.distance, duration: track.duration, dt: track.dt
      } }));
      updateReadout(true);
      schedule();
    }

    function stop() {
      selectionRequest += 1;
      if (pending) cancelAnimationFrame(pending);
      pending = 0;
      playing = false;
      previousTime = undefined;
      track = undefined;
      scrubbing = false;
      activePointer = null;
      canvas.classList.remove('is-orbiting');
    }

    async function play(index) {
      stop();
      if (unavailable) {
        showStatus('The 3D graphics context was lost. Reload the page to restart the replay.');
        return;
      }
      const request = selectionRequest;
      showStatus('Loading replay…');
      try {
        let payload;
        if (!tracks[index]) {
          const response = await fetch('assets/motion/' + champions[index].path);
          if (!response.ok) throw new Error('Missing result');
          payload = await response.json();
        }
        if (request !== selectionRequest || unavailable) return;
        setTrial(index, payload);
        showStatus('');
        setPlaying(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      } catch {
        if (request === selectionRequest && !unavailable) {
          showStatus('This replay could not load. Select the champion again to retry.');
        }
      }
    }

    playButton?.addEventListener('click', () => setPlaying(!playing));
    scrubber?.addEventListener('pointerdown', () => {
      scrubbing = true;
      previousTime = undefined;
    });
    function finishScrubbing() {
      if (!scrubbing) return;
      scrubbing = false;
      schedule();
    }
    document.addEventListener('pointerup', finishScrubbing);
    document.addEventListener('pointercancel', finishScrubbing);
    scrubber?.addEventListener('input', () => {
      if (!track) return;
      playhead = clamp(Number(scrubber.value), 0, track.duration);
      previousTime = undefined;
      updateReadout(true);
      schedule();
    });
    for (const button of speedButtons) {
      button.addEventListener('click', () => {
        const value = Number(button.dataset.speed);
        if (!Number.isFinite(value) || value <= 0) return;
        speed = value;
        speedButtons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      });
    }

    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || activePointer) return;
      activePointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add('is-orbiting');
    });
    canvas.addEventListener('pointermove', event => {
      if (activePointer?.id !== event.pointerId) return;
      orbit((activePointer.x - event.clientX) * 0.012, (event.clientY - activePointer.y) * 0.009);
      activePointer.x = event.clientX;
      activePointer.y = event.clientY;
    });
    canvas.addEventListener('lostpointercapture', event => {
      if (activePointer?.id !== event.pointerId) return;
      activePointer = null;
      canvas.classList.remove('is-orbiting');
    });
    canvas.addEventListener('wheel', event => {
      if (!canvas.matches(':focus') && !event.ctrlKey) return;
      event.preventDefault();
      const multiplier = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      zoom(Math.exp(clamp(event.deltaY * multiplier, -160, 160) * 0.002));
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
      const action = {
        ArrowLeft: () => orbit(-0.16, 0), ArrowRight: () => orbit(0.16, 0),
        ArrowUp: () => orbit(0, 0.12), ArrowDown: () => orbit(0, -0.12),
        '+': () => zoom(0.86), '=': () => zoom(0.86), '-': () => zoom(1.16),
        Home: reset, '0': reset, ' ': () => setPlaying(!playing)
      }[event.key];
      if (!action || !track) return;
      event.preventDefault();
      action();
    });
    resetButton?.addEventListener('click', reset);
    overviewButton?.addEventListener('click', toggleOverview);
    zoomIn?.addEventListener('click', () => zoom(0.86));
    zoomOut?.addEventListener('click', () => zoom(1.16));
    canvas.addEventListener('webglcontextlost', () => {
      unavailable = true;
      stop();
      showStatus('The 3D graphics context was lost. Reload the page to restart the replay.');
    });
    document.addEventListener('visibilitychange', () => { previousTime = undefined; });
    new ResizeObserver(schedule).observe(canvas);
    return { play };
  } catch (error) {
    console.error(error);
    throw error;
  }
}
