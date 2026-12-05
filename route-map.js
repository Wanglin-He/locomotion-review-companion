(() => {
  'use strict';

  const view = document.getElementById('motion-canvas');
  const canvas = document.getElementById('route-map');
  const context = canvas?.getContext('2d');
  if (!view || !context) return;

  let points;
  let bounds;
  let current;
  let layout;
  let pending;

  function schedule() {
    if (pending === undefined) pending = requestAnimationFrame(draw);
  }

  function project(width, height) {
    const margin = 13;
    const legendHeight = 19;
    const plotHeight = height - legendHeight;
    const spanX = Math.max(0.05, bounds.maxX - bounds.minX);
    const spanY = Math.max(0.05, bounds.maxY - bounds.minY);
    const scale = Math.min((width - 2 * margin) / spanX, (plotHeight - 2 * margin) / spanY);
    const originX = width / 2 - (bounds.minX + bounds.maxX) * scale / 2;
    const originY = plotHeight / 2 + (bounds.minY + bounds.maxY) * scale / 2;
    const route = new Path2D();
    route.moveTo(originX + points[0] * scale, originY - points[1] * scale);
    for (let i = 2; i < points.length; i += 2) {
      route.lineTo(originX + points[i] * scale, originY - points[i + 1] * scale);
    }
    return { width, height, plotHeight, originX, originY, scale, route };
  }

  function drawGrid({ width, plotHeight, originX, originY, scale }) {
    const step = scale < 13 ? scale * 2 : scale;
    context.beginPath();
    for (let x = originX % step; x < width; x += step) {
      context.moveTo(x, 0);
      context.lineTo(x, plotHeight);
    }
    for (let y = originY % step; y < plotHeight; y += step) {
      context.moveTo(0, y);
      context.lineTo(width, y);
    }
    context.strokeStyle = '#304858';
    context.lineWidth = 0.6;
    context.stroke();
  }

  function drawScale({ width, height, scale }) {
    const meters = [5, 2, 1, 0.5, 0.2, 0.1].find(value => value * scale <= Math.min(width * 0.23, 34));
    if (!meters) return;
    const y = height - 9;
    const x = 9;
    const end = x + meters * scale;
    context.beginPath();
    context.moveTo(x, y - 3);
    context.lineTo(x, y + 3);
    context.moveTo(x, y);
    context.lineTo(end, y);
    context.moveTo(end, y - 3);
    context.lineTo(end, y + 3);
    context.strokeStyle = '#93acbd';
    context.lineWidth = 1;
    context.stroke();
    context.fillStyle = '#bdcddd';
    context.fillText(meters + ' m', end + 5, y);
  }

  function drawEndpoint(x, y, label, width, finish) {
    context.beginPath();
    if (finish) {
      context.moveTo(x, y - 4);
      context.lineTo(x + 4, y);
      context.lineTo(x, y + 4);
      context.lineTo(x - 4, y);
      context.closePath();
    } else {
      context.arc(x, y, 3.5, 0, Math.PI * 2);
    }
    context.fillStyle = '#132432';
    context.fill();
    const marker = finish ? '#ffdb89' : '#c4e3f6';
    context.strokeStyle = marker;
    context.lineWidth = 1.4;
    context.stroke();
    context.fillStyle = marker;
    const placeLeft = x + context.measureText(label).width + 11 > width;
    context.textAlign = placeLeft ? 'right' : 'left';
    context.fillText(label, x + (placeLeft ? -8 : 8), y);
    context.textAlign = 'left';
  }

  function draw() {
    pending = undefined;
    if (!points) return;

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 42 || height < 55) return;
    const density = Math.min(2, window.devicePixelRatio || 1);
    const backingWidth = Math.round(width * density);
    const backingHeight = Math.round(height * density);
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    if (!layout || layout.width !== width || layout.height !== height) layout = project(width, height);

    const { originX, originY, scale, route } = layout;
    const x = world => originX + world * scale;
    const y = world => originY - world * scale;
    context.setTransform(backingWidth / width, 0, 0, backingHeight / height, 0, 0);
    context.clearRect(0, 0, width, height);
    context.font = '10px system-ui';
    context.textBaseline = 'middle';
    drawGrid(layout);

    context.lineJoin = 'round';
    context.lineCap = 'round';
    context.lineWidth = 2.2;
    context.strokeStyle = '#8097a9';
    context.stroke(route);

    if (current) {
      const end = 2 * Math.min(points.length / 2 - 1, Math.max(0, current.frame));
      context.beginPath();
      context.moveTo(x(points[0]), y(points[1]));
      for (let i = 2; i <= end; i += 2) context.lineTo(x(points[i]), y(points[i + 1]));
      context.lineTo(x(current.x), y(current.y));
      context.lineWidth = 2.7;
      context.strokeStyle = '#68e2c4';
      context.stroke();
    }

    drawEndpoint(x(points[0]), y(points[1]), 'Start', width, false);
    drawEndpoint(x(points.at(-2)), y(points.at(-1)), 'End', width, true);
    if (current) {
      context.beginPath();
      context.arc(x(current.x), y(current.y), 2.8, 0, Math.PI * 2);
      context.fillStyle = '#68e2c4';
      context.fill();
    }
    drawScale(layout);
  }

  view.addEventListener('motionroutechange', ({ detail }) => {
    points = detail.points;
    current = undefined;
    layout = undefined;
    bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (let i = 0; i < points.length; i += 2) {
      bounds.minX = Math.min(bounds.minX, points[i]);
      bounds.minY = Math.min(bounds.minY, points[i + 1]);
      bounds.maxX = Math.max(bounds.maxX, points[i]);
      bounds.maxY = Math.max(bounds.maxY, points[i + 1]);
    }
    schedule();
  });
  view.addEventListener('motionrouteprogress', ({ detail }) => {
    current = detail;
    schedule();
  });
  new ResizeObserver(schedule).observe(canvas);
})();
