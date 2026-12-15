import { COL_GAP, ROOT_GAP, ROW_GAP, cv } from './state.js';

function computeLayout(roots) {
  const nodes = new Map();
  const edges = [];

  function isExpanded(node) {
    return node.children.length > 0 && cv.expanded.has(node.id);
  }

  function measure(node) {
    if (!isExpanded(node)) {
      node.subtreeH = node.h;
      return node.subtreeH;
    }
    let total = 0;
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) total += ROW_GAP;
      total += measure(node.children[i]);
    }
    node.subtreeH = Math.max(node.h, total);
    return node.subtreeH;
  }

  function place(node, x, topY, depth) {
    node.depth = depth;
    node.x = Math.round(x);
    node.y = Math.round(topY + (node.subtreeH - node.h) / 2);
    node.expanded = isExpanded(node);
    nodes.set(node.id, node);

    if (!node.expanded) return;
    let childrenTotal = 0;
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) childrenTotal += ROW_GAP;
      childrenTotal += node.children[i].subtreeH;
    }
    let curY = topY + (node.subtreeH - childrenTotal) / 2;
    const childX = x + node.w + COL_GAP;
    for (const child of node.children) {
      place(child, childX, curY, depth + 1);
      edges.push({
        id: `${node.id}-->${child.id}`,
        from: node,
        to: child,
        live: Boolean(child.live),
      });
      curY += child.subtreeH + ROW_GAP;
    }
  }

  let curY = 0;
  for (let i = 0; i < roots.length; i++) {
    if (i > 0) curY += ROOT_GAP;
    measure(roots[i]);
    place(roots[i], 0, curY, 0);
    curY += roots[i].subtreeH;
  }

  return { nodes, edges };
}

function bezierPath(edge) {
  const x1 = edge.from.x + edge.from.w;
  const y1 = edge.from.y + edge.from.h / 2;
  const x2 = edge.to.x;
  const y2 = edge.to.y + edge.to.h / 2;
  const dx = Math.max(36, (x2 - x1) * 0.52);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export { bezierPath, computeLayout };
