'use strict';

const byId = (id) => document.getElementById(id);
const geometry = window.icosGeometry;
const { vertices, faces, planes } = geometry;
const occupied = Object.keys(geometry.legs).map(Number);
const letters = ['A', 'B', 'C'];
const label = (index) => 'P' + String(index + 1).padStart(2, '0');
const average = (points) => points[0].map((_, axis) =>
  points.reduce((total, point) => total + point[axis], 0) / points.length);
const dot = (a, b) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
const cross = ([ax, ay, az], [bx, by, bz]) => [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
const normalize = (point) => point.map((value) => value / Math.hypot(...point));

const centers = faces.map((face) => average(face.map((index) => vertices[index])));
const neighbors = faces.map((face) => faces.flatMap((other, index) =>
  other.filter((vertex) => face.includes(vertex)).length === 2 ? [index] : []));
const distances = neighbors.map((_, start) => {
  const result = Array(faces.length).fill(Infinity);
  result[start] = 0;
  const queue = [start];
  for (const current of queue) {
    for (const next of neighbors[current]) {
      if (result[next] !== Infinity) continue;
      result[next] = result[current] + 1;
      queue.push(next);
    }
  }
  return result;
});
const edges = [...new Set(faces.flatMap(([a, b, c]) => [[a, b], [b, c], [c, a]].map(
  (edge) => edge.sort((x, y) => x - y).join(',')
)))].map((edge) => edge.split(',').map(Number));

function initialView(plane) {
  const [x, y, z] = plane.normal;
  const yaw = Math.atan2(z, x) + 0.36;
  const pitch = Math.hypot(x, z) > 0.05 ? 0.28 : 0.58 * Math.sign(y);
  const visibleDirection = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const relevantFaces = new Set([...occupied, ...occupied.map((face) => plane.perm[face])]);
  const front = [...relevantFaces].filter((face) => dot(centers[face], visibleDirection) > 0).length;
  return front * 2 >= relevantFaces.size ? { yaw, pitch } : { yaw: yaw + Math.PI, pitch: -pitch };
}

function createModel(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return { select() {}, reset() {} };
  let index = 6;
  let view = initialView(planes[index]);
  let drag;
  let width = 0;
  let height = 0;

  function paint() {
    const actualWidth = canvas.clientWidth;
    const actualHeight = canvas.clientHeight;
    if (!actualWidth || !actualHeight) return;
    const density = Math.min(3, window.devicePixelRatio || 1);
    if (width !== actualWidth || height !== actualHeight || canvas.width !== Math.round(actualWidth * density)) {
      width = actualWidth;
      height = actualHeight;
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
    }
    const ctx = context;
    ctx.setTransform(density, 0, 0, density, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const ox = width / 2;
    const oy = height * .48;
    const radius = Math.min(width, height) * .37;
    const { normal, perm } = planes[index];
    const sy = Math.sin(view.yaw), cy = Math.cos(view.yaw);
    const sx = Math.sin(view.pitch), cx = Math.cos(view.pitch);

    function rotate([x, y, z]) {
      const depth = -x * sy + z * cy;
      return [x * cy + z * sy, y * cx - depth * sx, y * sx + depth * cx];
    }
    function project(point) {
      const [x, y, z] = rotate(point);
      return [ox + x * radius, oy - y * radius, z];
    }
    function path(points, closed = false) {
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (const [x, y] of points.slice(1)) ctx.lineTo(x, y);
      if (closed) ctx.closePath();
    }
    function stroke(points, color) {
      path(points);
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    ctx.lineWidth = 1;
    ctx.fillStyle = '#88b6ac35';
    for (let x = (width % 22) / 2 + 11; x < width; x += 22) {
      for (let y = (height % 22) / 2 + 11; y < height; y += 22) ctx.fillRect(x, y, 1.2, 1.2);
    }
    ctx.setLineDash([3, 5]);
    for (const multiplier of [1.07, 1.29]) {
      ctx.beginPath();
      ctx.arc(ox, oy, radius * multiplier, 0, 2 * Math.PI);
      ctx.strokeStyle = '#79b1aa42';
      ctx.stroke();
    }
    stroke([[ox - radius * 1.4, oy], [ox + radius * 1.4, oy]], '#79b1aa3c');
    stroke([[ox, oy - radius * 1.27], [ox, oy + radius * 1.27]], '#79b1aa3c');
    ctx.setLineDash([]);

    const points = vertices.map(project);
    const projectedCenters = centers.map(project);
    const drawnFaces = faces.map((face, faceIndex) => ({ face, faceIndex, depth: projectedCenters[faceIndex][2] }))
      .sort((a, b) => a.depth - b.depth);
    const mapped = new Map(occupied.map((face, leg) => [perm[face], leg]));
    const u = normalize(cross(normal, Math.abs(normal[1]) > .85 ? [1, 0, 0] : [0, 1, 0]));
    const v = normalize(cross(normal, u));

    function planePoint(a, b) {
      return project(u.map((value, axis) => a * value + b * v[axis]));
    }

    function drawPlane(fill, outline, grid) {
      const disk = Array.from({ length: 64 }, (_, step) => {
        const angle = step * Math.PI / 32;
        return planePoint(1.24 * Math.cos(angle), 1.24 * Math.sin(angle));
      });
      path(disk, true);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = outline;
      ctx.stroke();
      for (const coordinate of [-.75, -.5, -.25, 0, .25, .5, .75]) {
        const endpoint = Math.sqrt(1.24 ** 2 - coordinate ** 2);
        stroke([planePoint(-endpoint, coordinate), planePoint(endpoint, coordinate)], grid);
        stroke([planePoint(coordinate, -endpoint), planePoint(coordinate, endpoint)], grid);
      }
    }

    drawPlane('#77e4c12a', '#8df2d7a0', '#a0f2df39');
    for (const { face, faceIndex, depth } of drawnFaces) {
      if (depth <= 0) continue;
      const leg = occupied.indexOf(faceIndex);
      const tint = Math.round(Math.max(0, dot(normalize(rotate(centers[faceIndex])), [-.55, .55, .62])) * 34);
      path(face.map((vertex) => points[vertex]), true);
      ctx.fillStyle = leg >= 0 ? `rgb(${33 + tint},${107 + tint},${169 + tint})`
        : mapped.has(faceIndex) ? '#be8744' : `rgb(${29 + tint},${66 + tint},${70 + tint})`;
      ctx.fill();
      ctx.strokeStyle = '#b1d9d29c';
      ctx.lineWidth = 1.05;
      ctx.stroke();
    }

    ctx.setLineDash([3, 5]);
    ctx.lineWidth = .8;
    for (const [a, b] of edges) {
      if (points[a][2] + points[b][2] < 0) stroke([points[a], points[b]], '#b5ddd449');
    }
    ctx.setLineDash([]);
    drawPlane('#6ad6b419', '#91f5d3bf', '#8af0d02f');

    for (const [faceIndex, [x, y, depth]] of projectedCenters.entries()) {
      const leg = occupied.indexOf(faceIndex);
      const referenceLeg = mapped.get(faceIndex);
      if (depth <= 0 || (leg < 0 && referenceLeg === undefined)) continue;
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fillStyle = leg >= 0 ? '#112731dd' : '#452d16e5';
      ctx.fill();
      ctx.fillStyle = leg >= 0 ? '#d9f4ff' : '#ffecbf';
      ctx.font = '600 12px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(leg >= 0 ? letters[leg] : letters[referenceLeg] + '′', x, y + 1);
    }
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, id: event.pointerId };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    view.yaw += (event.clientX - drag.x) * .012;
    view.pitch += (event.clientY - drag.y) * .012;
    drag.x = event.clientX;
    drag.y = event.clientY;
    paint();
  });
  canvas.addEventListener('lostpointercapture', (event) => {
    if (drag?.id === event.pointerId) drag = undefined;
  });
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  canvas.addEventListener('keydown', (event) => {
    if (!Object.hasOwn(arrows, event.key)) return;
    event.preventDefault();
    const [x, y] = arrows[event.key];
    view.yaw += x * .16;
    view.pitch += y * .16;
    paint();
  });
  new ResizeObserver(paint).observe(canvas);
  paint();

  return {
    select(newIndex) {
      index = newIndex;
      view = initialView(planes[index]);
      paint();
    },
    reset() {
      view = initialView(planes[index]);
      paint();
    }
  };
}

const lab = createModel(byId('lab-model'));
byId('reset-view').addEventListener('click', () => lab.reset());
const planeButtons = planes.map((_, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label(index);
  button.setAttribute('aria-label', 'Reflection plane P' + (index + 1));
  button.addEventListener('click', () => selectPlane(index));
  byId('planes').append(button);
  return button;
});

function selectPlane(index) {
  const { F, J, perm } = planes[index];
  lab.select(index);
  planeButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
  byId('plane-badge').textContent = label(index) + ' · Reflection plane';
  byId('plane-label').textContent = 'P' + (index + 1);
  byId('score-f').textContent = F;
  byId('score-j').textContent = J;
  const exact = F === 0 && J === 0;
  const mismatch = occupied.filter((face) => !occupied.includes(perm[face])).length;
  byId('plane-status').textContent = exact ? 'Exact mirror match' : 'Reflection mismatch';
  byId('plane-status').dataset.exact = String(exact);
  byId('plane-description').textContent = exact
    ? 'All three reflected legs match.'
    : mismatch === 1 ? 'One leg reflects onto an empty face.' : mismatch + ' legs reflect onto empty faces.';
  byId('legs').innerHTML = occupied.map((face, leg) => {
    const target = perm[face];
    const matched = occupied.indexOf(target);
    const description = matched === leg ? 'Maps to its own face'
      : matched >= 0 ? 'Maps to leg ' + letters[matched] + '’s face' : 'Maps to empty face ' + letters[leg] + '′';
    const distance = matched >= 0 ? 0 : distances[face][target];
    return `<div class="leg-row"><b>${letters[leg]}</b><span>${description}</span><span>+${distance} ${distance === 1 ? 'step' : 'steps'}</span></div>`;
  }).join('');
}
selectPlane(6);

const champions = window.icosChampionReplays ?? [];
const resultsSummary = byId('champion-results-summary');

if (champions.length) {
  const best = champions.reduce((leader, champion) => champion.result > leader.result ? champion : leader);
  const mean = champions.reduce((sum, champion) => sum + champion.result, 0) / champions.length;
  const barMax = Math.ceil(best.result);
  resultsSummary.textContent = 'The champions averaged ' + mean.toFixed(2) +
    ' m. Seed ' + best.seed + ' led at ' + best.result.toFixed(2) + ' m.';
  byId('champion-results-body').innerHTML = champions.map(champion => `<tr class="${champion === best ? 'result-best' : ''}">
    <th scope="row">${champion.seed}</th>
    <td>(${champion.joints.join(', ')})</td>
    <td>
      <div class="result-progress">
        <span class="result-bar" aria-hidden="true" style="--progress:${champion.result / barMax * 100}%"></span>
        <strong>${champion.result.toFixed(2)} m</strong>
      </div>
    </td>
  </tr>`).join('');
} else {
  resultsSummary.textContent = 'Champion results are unavailable.';
}

const motionCanvas = byId('motion-canvas');
const motionTotal = byId('motion-time-total');
const motionTraveled = byId('motion-traveled');
const motionFromStart = byId('motion-from-start');

motionCanvas.addEventListener('motionroutechange', ({ detail }) => {
  motionTotal.textContent = ' / ' + detail.duration.toFixed(2).replace(/\.00$/, '') + ' s';
});

motionCanvas.addEventListener('motionrouteprogress', ({ detail }) => {
  motionTraveled.textContent = detail.cumulative.toFixed(2) + ' m';
  motionFromStart.textContent = detail.displacement.toFixed(2) + ' m';
});
