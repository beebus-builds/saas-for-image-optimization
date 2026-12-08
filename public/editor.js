(() => {
  'use strict';

  const MAX_DOCUMENT_SIDE = 3000;
  const HISTORY_LIMIT = 100;
  const byId = id => document.getElementById(id);
  const canvas = byId('documentCanvas');
  const canvasContext = canvas.getContext('2d');
  const stage = byId('canvasStage');
  const layerList = byId('layerList');
  const undoStack = [];
  const redoStack = [];
  let nextLayerId = 1;
  let opacityStart = null;
  let opacityLayerId = null;
  let transformStart = null;
  let transformLayerId = null;

  const state = {
    width: 1200,
    height: 800,
    layers: [],
    activeLayerId: null,
    tool: 'brush',
    brushSize: 24,
    color: '#b96b4a',
    textSize: 48,
    stroke: null,
  };

  function getLayer(id) {
    return state.layers.find(layer => layer.id === id) || null;
  }

  function getActiveLayer() {
    return getLayer(state.activeLayerId);
  }

  function setStatus(message, isError = false) {
    const status = byId('statusMessage');
    status.textContent = message;
    status.classList.toggle('error', isError);
  }

  function fitCanvas() {
    const availableWidth = Math.max(100, stage.clientWidth - 48);
    const availableHeight = Math.max(100, stage.clientHeight - 48);
    const scale = Math.min(availableWidth / state.width, availableHeight / state.height, 1);
    canvas.style.width = `${Math.max(1, state.width * scale)}px`;
    canvas.style.height = `${Math.max(1, state.height * scale)}px`;
  }

  function drawLayer(context, layer) {
    if (!layer.visible) return;
    const transform = layer.transform;
    context.save();
    context.globalAlpha = layer.opacity;
    context.translate(state.width / 2 + transform.x, state.height / 2 + transform.y);
    context.rotate(transform.rotation * Math.PI / 180);
    context.scale(transform.scale / 100, transform.scale / 100);
    context.drawImage(layer.canvas, -state.width / 2, -state.height / 2);
    context.restore();
  }

  function renderComposite() {
    if (canvas.width !== state.width) canvas.width = state.width;
    if (canvas.height !== state.height) canvas.height = state.height;
    canvasContext.clearRect(0, 0, state.width, state.height);
    for (const layer of state.layers) drawLayer(canvasContext, layer);
    byId('emptyNotice').hidden = state.layers.length > 0;
    byId('documentDimensions').textContent = `${state.width} × ${state.height} px`;
    byId('exportButton').disabled = state.layers.length === 0;
    fitCanvas();
  }

  function updateHistoryButtons() {
    byId('undoButton').disabled = undoStack.length === 0;
    byId('redoButton').disabled = redoStack.length === 0;
  }

  function createLayer(name, kind = 'paint', baseCanvas = null) {
    const layerCanvas = document.createElement('canvas');
    layerCanvas.width = state.width;
    layerCanvas.height = state.height;
    const layer = {
      id: String(nextLayerId++),
      name,
      kind,
      visible: true,
      opacity: 1,
      transform: { x: 0, y: 0, scale: 100, rotation: 0 },
      baseCanvas,
      canvas: layerCanvas,
      context: layerCanvas.getContext('2d'),
      commands: [],
    };
    redrawLayer(layer);
    return layer;
  }

  function redrawLayer(layer) {
    layer.context.clearRect(0, 0, state.width, state.height);
    if (layer.baseCanvas) layer.context.drawImage(layer.baseCanvas, 0, 0);
    for (const command of layer.commands) drawCommand(layer.context, command);
  }

  function drawCommand(context, command) {
    context.save();
    if (command.type === 'text') {
      context.fillStyle = command.color;
      context.font = `${command.fontSize}px sans-serif`;
      context.textBaseline = 'top';
      context.fillText(command.text, command.x, command.y);
      context.restore();
      return;
    }
    if (command.type === 'shape') {
      const left = Math.min(command.start.x, command.end.x);
      const top = Math.min(command.start.y, command.end.y);
      const width = Math.max(1, Math.abs(command.end.x - command.start.x));
      const height = Math.max(1, Math.abs(command.end.y - command.start.y));
      context.strokeStyle = command.color;
      context.fillStyle = command.color;
      context.lineWidth = command.size;
      context.beginPath();
      if (command.shape === 'rectangle') {
        context.rect(left, top, width, height);
      } else {
        context.ellipse(left + width / 2, top + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      }
      if (command.style === 'filled') context.fill();
      else context.stroke();
      context.restore();
      return;
    }
    if (!command.points || !command.points.length) {
      context.restore();
      return;
    }
    context.globalCompositeOperation = command.tool === 'eraser' ? 'destination-out' : 'source-over';
    context.strokeStyle = command.color;
    context.fillStyle = command.color;
    context.lineWidth = command.size;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(command.points[0].x, command.points[0].y);
    if (command.points.length === 1) {
      context.lineTo(command.points[0].x + 0.01, command.points[0].y + 0.01);
    } else {
      for (let i = 1; i < command.points.length; i++) {
        context.lineTo(command.points[i].x, command.points[i].y);
      }
    }
    context.stroke();
    context.restore();
  }

  function insertLayer(layer, index) {
    if (state.layers.includes(layer)) return;
    state.layers.splice(Math.max(0, Math.min(index, state.layers.length)), 0, layer);
  }

  function removeLayer(layer) {
    const index = state.layers.indexOf(layer);
    if (index >= 0) state.layers.splice(index, 1);
    return index;
  }

  function addLayer(layer) {
    const previousActiveId = state.activeLayerId;
    const index = state.layers.length;
    insertLayer(layer, index);
    state.activeLayerId = layer.id;
    pushHistory({ type: 'layer-add', layer, index, previousActiveId });
    refresh();
    setStatus(`${layer.name} added.`);
  }

  function pushHistory(action) {
    undoStack.push(action);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack.length = 0;
    updateHistoryButtons();
  }

  function applyHistory(action, direction) {
    const undoing = direction === 'undo';
    switch (action.type) {
      case 'stroke': {
        if (undoing) {
          const index = action.layer.commands.lastIndexOf(action.command);
          if (index >= 0) action.layer.commands.splice(index, 1);
        } else {
          action.layer.commands.push(action.command);
        }
        redrawLayer(action.layer);
        break;
      }
      case 'layer-add':
        if (undoing) {
          removeLayer(action.layer);
          state.activeLayerId = getLayer(action.previousActiveId)?.id || state.layers[state.layers.length - 1]?.id || null;
        } else {
          insertLayer(action.layer, action.index);
          state.activeLayerId = action.layer.id;
        }
        break;
      case 'layer-delete':
        if (undoing) {
          insertLayer(action.layer, action.index);
          state.activeLayerId = getLayer(action.previousActiveId)?.id || action.layer.id;
        } else {
          removeLayer(action.layer);
          state.activeLayerId = state.layers[state.layers.length - 1]?.id || null;
        }
        break;
      case 'layer-move': {
        const from = undoing ? action.to : action.from;
        const to = undoing ? action.from : action.to;
        const index = state.layers.indexOf(action.layer);
        if (index >= 0) {
          state.layers.splice(index, 1);
          insertLayer(action.layer, to);
        }
        break;
      }
      case 'visibility':
        action.layer.visible = undoing ? action.before : action.after;
        break;
      case 'opacity':
        action.layer.opacity = undoing ? action.before : action.after;
        break;
      case 'transform':
        action.layer.transform = { ...(undoing ? action.before : action.after) };
        break;
      case 'rename':
        action.layer.name = undoing ? action.before : action.after;
        break;
      default:
        throw new Error(`Unknown history action: ${action.type}`);
    }
  }

  function undo() {
    const action = undoStack.pop();
    if (!action) return;
    applyHistory(action, 'undo');
    redoStack.push(action);
    refresh();
    setStatus('Undid the last change.');
  }

  function redo() {
    const action = redoStack.pop();
    if (!action) return;
    applyHistory(action, 'redo');
    undoStack.push(action);
    refresh();
    setStatus('Restored the change.');
  }

  function refresh() {
    renderComposite();
    renderLayers();
    updateActiveLayerControls();
    updateHistoryButtons();
  }

  function selectLayer(id) {
    if (!getLayer(id)) return;
    state.activeLayerId = id;
    refresh();
  }

  function renderLayers() {
    layerList.replaceChildren();
    const layers = [...state.layers].reverse();
    for (const layer of layers) {
      const index = state.layers.indexOf(layer);
      const item = document.createElement('li');
      item.className = `layer-item${layer.id === state.activeLayerId ? ' active' : ''}`;

      const main = document.createElement('div');
      main.className = 'layer-main';

      const visibility = document.createElement('button');
      visibility.type = 'button';
      visibility.className = 'visibility-button';
      visibility.textContent = layer.visible ? '◉' : '○';
      visibility.title = layer.visible ? 'Hide layer' : 'Show layer';
      visibility.setAttribute('aria-label', `${layer.visible ? 'Hide' : 'Show'} ${layer.name}`);
      visibility.setAttribute('aria-pressed', String(layer.visible));
      visibility.addEventListener('click', () => {
        const before = layer.visible;
        layer.visible = !before;
        pushHistory({ type: 'visibility', layer, before, after: layer.visible });
        refresh();
      });

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'layer-select';
      select.textContent = layer.name;
      select.title = `Select ${layer.name}`;
      select.addEventListener('click', () => selectLayer(layer.id));

      main.append(visibility, select);
      item.append(main);

      const actions = document.createElement('div');
      actions.className = 'layer-actions';
      for (const [label, delta, disabled] of [
        ['Move layer up', 1, index === state.layers.length - 1],
        ['Move layer down', -1, index === 0],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'layer-action';
        button.textContent = delta > 0 ? '↑' : '↓';
        button.title = label;
        button.setAttribute('aria-label', label);
        button.disabled = disabled;
        button.addEventListener('click', () => moveLayer(layer, delta));
        actions.append(button);
      }

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'layer-action';
      remove.textContent = '×';
      remove.title = 'Delete layer';
      remove.setAttribute('aria-label', `Delete ${layer.name}`);
      remove.addEventListener('click', () => deleteLayer(layer));
      actions.append(remove);
      item.append(actions);
      layerList.append(item);
    }
    byId('layerCount').textContent = String(state.layers.length);
    byId('emptyLayers').hidden = state.layers.length > 0;
  }

  function updateActiveLayerControls() {
    const layer = getActiveLayer();
    const controls = byId('activeLayerControls');
    controls.hidden = !layer;
    if (layer) {
      byId('layerOpacity').value = String(Math.round(layer.opacity * 100));
      byId('layerOpacityValue').value = `${Math.round(layer.opacity * 100)}%`;
      byId('layerOpacityValue').textContent = `${Math.round(layer.opacity * 100)}%`;
      byId('layerOffsetX').value = String(layer.transform.x);
      byId('layerOffsetY').value = String(layer.transform.y);
      byId('layerScale').value = String(layer.transform.scale);
      byId('layerRotation').value = String(layer.transform.rotation);
      byId('resetLayerTransform').disabled =
        layer.transform.x === 0 && layer.transform.y === 0 &&
        layer.transform.scale === 100 && layer.transform.rotation === 0;
    }
  }

  function moveLayer(layer, delta) {
    const from = state.layers.indexOf(layer);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= state.layers.length) return;
    state.layers.splice(from, 1);
    state.layers.splice(to, 0, layer);
    pushHistory({ type: 'layer-move', layer, from, to });
    refresh();
    setStatus(`${layer.name} moved.`);
  }

  function deleteLayer(layer) {
    const index = state.layers.indexOf(layer);
    if (index < 0) return;
    const previousActiveId = state.activeLayerId;
    removeLayer(layer);
    if (state.activeLayerId === layer.id) state.activeLayerId = state.layers[state.layers.length - 1]?.id || null;
    pushHistory({ type: 'layer-delete', layer, index, previousActiveId });
    refresh();
    setStatus(`${layer.name} deleted. Undo is available.`);
  }

  function addPaintLayer() {
    addLayer(createLayer(`Paint ${nextLayerId}`));
  }

  function setDocumentSize(width, height) {
    state.width = width;
    state.height = height;
    canvas.width = width;
    canvas.height = height;
    renderComposite();
  }

  function decodeImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`Could not open "${file.name}". Try another image.`));
      };
      image.src = url;
    });
  }

  async function importFiles(fileList) {
    const files = Array.from(fileList).filter(file => file.type.startsWith('image/'));
    if (!files.length) {
      setStatus('Choose an image file to add.', true);
      return;
    }

    for (const file of files) {
      try {
        const image = await decodeImage(file);
        const firstImage = state.layers.length === 0;
        if (firstImage) {
          const scale = Math.min(1, MAX_DOCUMENT_SIDE / image.naturalWidth, MAX_DOCUMENT_SIDE / image.naturalHeight);
          setDocumentSize(
            Math.max(1, Math.round(image.naturalWidth * scale)),
            Math.max(1, Math.round(image.naturalHeight * scale))
          );
        }

        const baseCanvas = document.createElement('canvas');
        baseCanvas.width = state.width;
        baseCanvas.height = state.height;
        const context = baseCanvas.getContext('2d');
        const scale = Math.min(state.width / image.naturalWidth, state.height / image.naturalHeight, 1);
        const width = Math.max(1, image.naturalWidth * scale);
        const height = Math.max(1, image.naturalHeight * scale);
        context.drawImage(image, (state.width - width) / 2, (state.height - height) / 2, width, height);

        const name = file.name.replace(/\.[^.]+$/, '') || 'Image';
        addLayer(createLayer(name, 'image', baseCanvas));
        if (firstImage) addPaintLayer();
      } catch (error) {
        setStatus(error.message, true);
      }
    }
    byId('imageFiles').value = '';
  }

  function pointFromEvent(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * state.width / bounds.width,
      y: (event.clientY - bounds.top) * state.height / bounds.height,
    };
  }

  function pointOnLayer(point, layer) {
    const transform = layer.transform;
    const angle = -transform.rotation * Math.PI / 180;
    const dx = point.x - state.width / 2 - transform.x;
    const dy = point.y - state.height / 2 - transform.y;
    const x = (dx * Math.cos(angle) - dy * Math.sin(angle)) / (transform.scale / 100);
    const y = (dx * Math.sin(angle) + dy * Math.cos(angle)) / (transform.scale / 100);
    return { x: x + state.width / 2, y: y + state.height / 2 };
  }

  function drawSegment(layer, command, from, to) {
    const context = layer.context;
    context.save();
    context.globalCompositeOperation = command.tool === 'eraser' ? 'destination-out' : 'source-over';
    context.strokeStyle = command.color;
    context.lineWidth = command.size;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
    context.restore();
  }

  function placeText(point) {
    const text = byId('textContent').value.trim();
    if (!text) {
      setStatus('Type some text before placing it.', true);
      byId('textContent').focus();
      return;
    }
    const layer = createLayer(`Text: ${text.slice(0, 24)}`, 'text');
    layer.commands.push({
      type: 'text',
      text,
      x: point.x,
      y: point.y,
      color: state.color,
      fontSize: state.textSize,
    });
    redrawLayer(layer);
    addLayer(layer);
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const point = pointFromEvent(event);
    if (state.tool === 'text') {
      placeText(point);
      return;
    }
    if (state.tool === 'rectangle' || state.tool === 'ellipse') {
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      state.stroke = {
        command: {
          type: 'shape',
          shape: state.tool,
          start: point,
          end: point,
          color: state.color,
          size: state.brushSize,
          style: byId('shapeStyle').value,
        },
      };
      return;
    }
    if (!state.layers.length) return;
    const layer = getActiveLayer();
    if (!layer) {
      setStatus('Choose a layer or add a paint layer before drawing.', true);
      return;
    }
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    const layerPoint = pointOnLayer(point, layer);
    const command = {
      tool: state.tool,
      color: state.color,
      size: state.brushSize,
      points: [layerPoint],
    };
    state.stroke = { layer, command };
    drawCommand(layer.context, command);
    renderComposite();
  });

  canvas.addEventListener('pointermove', event => {
    if (!state.stroke) return;
    const point = pointFromEvent(event);
    if (state.stroke.command.type === 'shape') {
      state.stroke.command.end = point;
      renderComposite();
      drawCommand(canvasContext, state.stroke.command);
      return;
    }
    const layerPoint = pointOnLayer(point, state.stroke.layer);
    const points = state.stroke.command.points;
    drawSegment(state.stroke.layer, state.stroke.command, points[points.length - 1], layerPoint);
    points.push(layerPoint);
    renderComposite();
  });

  function finishStroke() {
    if (!state.stroke) return;
    const { layer, command } = state.stroke;
    state.stroke = null;
    if (command.type === 'shape') {
      const name = command.shape === 'rectangle' ? 'Rectangle' : 'Ellipse';
      const shapeLayer = createLayer(`${name} ${nextLayerId}`, 'shape');
      shapeLayer.commands.push(command);
      redrawLayer(shapeLayer);
      addLayer(shapeLayer);
      return;
    }
    layer.commands.push(command);
    redrawLayer(layer);
    pushHistory({ type: 'stroke', layer, command });
    renderComposite();
    setStatus(`${state.tool === 'brush' ? 'Brush' : 'Eraser'} stroke added.`);
  }

  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);

  document.querySelectorAll('[data-tool]').forEach(button => {
    button.addEventListener('click', () => {
      state.tool = button.dataset.tool;
      document.querySelectorAll('[data-tool]').forEach(toolButton => {
        const selected = toolButton === button;
        toolButton.classList.toggle('selected', selected);
        toolButton.setAttribute('aria-pressed', String(selected));
      });
      canvas.classList.toggle('eraser-cursor', state.tool === 'eraser');
      canvas.classList.toggle('text-cursor', state.tool === 'text');
      byId('textControls').hidden = state.tool !== 'text';
      byId('shapeControls').hidden = state.tool !== 'rectangle' && state.tool !== 'ellipse';
      byId('brushSizeControls').hidden = state.tool === 'text';
      byId('brushSizeLabel').textContent =
        state.tool === 'rectangle' || state.tool === 'ellipse' ? 'Stroke width' : 'Brush size';
    });
  });

  byId('brushSize').addEventListener('input', event => {
    state.brushSize = Number(event.target.value);
    byId('brushSizeValue').value = `${state.brushSize} px`;
    byId('brushSizeValue').textContent = `${state.brushSize} px`;
  });

  byId('brushColor').addEventListener('input', event => {
    state.color = event.target.value;
    byId('brushColorValue').textContent = state.color.toUpperCase();
  });

  byId('textSize').addEventListener('change', event => {
    const size = Number(event.target.value);
    state.textSize = Number.isFinite(size) ? Math.max(8, Math.min(240, size)) : 48;
    event.target.value = String(state.textSize);
  });

  function beginOpacityEdit() {
    const layer = getActiveLayer();
    opacityStart = layer ? layer.opacity : null;
    opacityLayerId = layer ? layer.id : null;
  }

  byId('layerOpacity').addEventListener('focus', beginOpacityEdit);
  byId('layerOpacity').addEventListener('pointerdown', beginOpacityEdit);
  byId('layerOpacity').addEventListener('input', event => {
    const layer = getActiveLayer();
    if (!layer) return;
    if (opacityLayerId !== layer.id) beginOpacityEdit();
    layer.opacity = Number(event.target.value) / 100;
    byId('layerOpacityValue').value = `${event.target.value}%`;
    byId('layerOpacityValue').textContent = `${event.target.value}%`;
    renderComposite();
  });
  byId('layerOpacity').addEventListener('change', () => {
    const layer = getLayer(opacityLayerId);
    if (layer && opacityStart !== null && layer.opacity !== opacityStart) {
      pushHistory({ type: 'opacity', layer, before: opacityStart, after: layer.opacity });
    }
    opacityStart = null;
    opacityLayerId = null;
  });

  const transformFields = [
    { id: 'layerOffsetX', key: 'x', min: -6000, max: 6000 },
    { id: 'layerOffsetY', key: 'y', min: -6000, max: 6000 },
    { id: 'layerScale', key: 'scale', min: 1, max: 400 },
    { id: 'layerRotation', key: 'rotation', min: -180, max: 180 },
  ];

  function copyTransform(transform) {
    return { x: transform.x, y: transform.y, scale: transform.scale, rotation: transform.rotation };
  }

  function sameTransform(left, right) {
    return left.x === right.x && left.y === right.y &&
      left.scale === right.scale && left.rotation === right.rotation;
  }

  function beginTransformEdit() {
    const layer = getActiveLayer();
    transformStart = layer ? copyTransform(layer.transform) : null;
    transformLayerId = layer ? layer.id : null;
  }

  function updateTransform(event) {
    const layer = getActiveLayer();
    if (!layer) return;
    if (transformLayerId !== layer.id || !transformStart) beginTransformEdit();
    const field = transformFields.find(item => item.id === event.target.id);
    if (!field) return;
    const value = Number(event.target.value);
    if (!Number.isFinite(value)) return;
    const boundedValue = Math.max(field.min, Math.min(field.max, value));
    event.target.value = String(boundedValue);
    layer.transform[field.key] = boundedValue;
    byId('resetLayerTransform').disabled =
      layer.transform.x === 0 && layer.transform.y === 0 &&
      layer.transform.scale === 100 && layer.transform.rotation === 0;
    renderComposite();
  }

  function finishTransformEdit() {
    const layer = getLayer(transformLayerId);
    if (layer && transformStart && !sameTransform(transformStart, layer.transform)) {
      pushHistory({
        type: 'transform',
        layer,
        before: transformStart,
        after: copyTransform(layer.transform),
      });
      setStatus(`${layer.name} transformed.`);
    }
    transformStart = null;
    transformLayerId = null;
  }

  transformFields.forEach(field => {
    const input = byId(field.id);
    input.addEventListener('focus', beginTransformEdit);
    input.addEventListener('pointerdown', beginTransformEdit);
    input.addEventListener('input', updateTransform);
    input.addEventListener('change', finishTransformEdit);
  });

  byId('resetLayerTransform').addEventListener('click', () => {
    const layer = getActiveLayer();
    if (!layer) return;
    const before = copyTransform(layer.transform);
    const after = { x: 0, y: 0, scale: 100, rotation: 0 };
    if (sameTransform(before, after)) return;
    layer.transform = after;
    pushHistory({ type: 'transform', layer, before, after: copyTransform(after) });
    refresh();
    setStatus(`${layer.name} transform reset.`);
  });

  byId('undoButton').addEventListener('click', undo);
  byId('redoButton').addEventListener('click', redo);
  byId('addLayerButton').addEventListener('click', addPaintLayer);
  byId('addLayerSmallButton').addEventListener('click', addPaintLayer);
  byId('imageFiles').addEventListener('change', event => importFiles(event.target.files));

  stage.addEventListener('dragover', event => {
    event.preventDefault();
    stage.classList.add('dragging');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('dragging'));
  stage.addEventListener('drop', event => {
    event.preventDefault();
    stage.classList.remove('dragging');
    importFiles(event.dataTransfer.files);
  });

  byId('exportButton').addEventListener('click', () => {
    try {
      const output = document.createElement('canvas');
      output.width = state.width;
      output.height = state.height;
      const context = output.getContext('2d');
      for (const layer of state.layers) drawLayer(context, layer);
      output.toBlob(blob => {
        if (!blob) {
          setStatus('PNG export failed. Try a smaller image.', true);
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'imagepro-canvas.png';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus('PNG exported.');
      }, 'image/png');
    } catch (error) {
      setStatus(`PNG export failed: ${error.message}`, true);
    }
  });

  document.addEventListener('keydown', event => {
    const target = event.target;
    const editingText = target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redo();
      return;
    }
    if (editingText || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'b') byId('brushTool').click();
    if (key === 'e') byId('eraserTool').click();
    if (key === 't') byId('textTool').click();
    if (key === 'r') byId('rectangleTool').click();
    if (key === 'o') byId('ellipseTool').click();
  });

  if ('ResizeObserver' in window) new ResizeObserver(fitCanvas).observe(stage);
  window.addEventListener('resize', fitCanvas);
  refresh();
})();
