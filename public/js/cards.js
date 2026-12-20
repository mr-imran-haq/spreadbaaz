/* Card rendering: inline SVG faces, CSS backs. Suits: S=Trump(Pan) H=Love C=Chira D=Dice */
(function () {
  const RED = '#b3202f';
  const INK = '#121a17';
  const LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const SUIT_NAME = { S: 'Trump', H: 'Love', C: 'Chira', D: 'Dice' };
  const SUIT_COLOR = { S: INK, C: INK, H: RED, D: RED };

  // 24x24 suit symbols
  const SPRITE = `
<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <symbol id="sym-H" viewBox="0 0 24 24"><path d="M12 22.2C12 22.2 1.6 15 1.6 8.3 1.6 4.8 4.3 2.3 7.4 2.3c1.9 0 3.6 1 4.6 2.5 1-1.5 2.7-2.5 4.6-2.5 3.1 0 5.8 2.5 5.8 6 0 6.7-10.4 13.9-10.4 13.9z"/></symbol>
    <symbol id="sym-D" viewBox="0 0 24 24"><path d="M12 1.2 21.6 12 12 22.8 2.4 12z"/></symbol>
    <symbol id="sym-S" viewBox="0 0 24 24"><path d="M12 1.3C12 1.3 2.2 9 2.2 14.4c0 2.8 2.1 4.7 4.6 4.7 1.6 0 3-.8 4-2.2-.1 2.1-.8 4.1-2.5 5.8h7.4c-1.7-1.7-2.4-3.7-2.5-5.8 1 1.4 2.4 2.2 4 2.2 2.5 0 4.6-1.9 4.6-4.7C21.8 9 12 1.3 12 1.3z"/></symbol>
    <symbol id="sym-C" viewBox="0 0 24 24"><circle cx="12" cy="6.4" r="4.7"/><circle cx="6" cy="14.2" r="4.7"/><circle cx="18" cy="14.2" r="4.7"/><path d="M12 11.5c0 4.6-.9 7.6-3.8 10.5h7.6c-2.9-2.9-3.8-5.9-3.8-10.5z"/></symbol>
  </defs>
</svg>`;

  // pip positions in a 100x140 face
  const X = [32, 50, 68];
  const PIPS = {
    2: [[50, 34], [50, 106]],
    3: [[50, 34], [50, 70], [50, 106]],
    4: [[32, 34], [68, 34], [32, 106], [68, 106]],
    5: [[32, 34], [68, 34], [50, 70], [32, 106], [68, 106]],
    6: [[32, 34], [68, 34], [32, 70], [68, 70], [32, 106], [68, 106]],
    7: [[32, 34], [68, 34], [50, 52], [32, 70], [68, 70], [32, 106], [68, 106]],
    8: [[32, 34], [68, 34], [50, 52], [32, 70], [68, 70], [50, 88], [32, 106], [68, 106]],
    9: [[32, 31], [68, 31], [32, 56], [68, 56], [50, 70], [32, 84], [68, 84], [32, 109], [68, 109]],
    10: [[32, 31], [68, 31], [50, 43], [32, 56], [68, 56], [32, 84], [68, 84], [50, 97], [32, 109], [68, 109]],
  };

  const cache = new Map();

  function face(r, s) {
    const lab = LABEL[r] || String(r);
    const col = SUIT_COLOR[s];
    let body = '';
    const pip = (x, y, size, flip) =>
      `<use href="#sym-${s}" x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}"${flip ? ` transform="rotate(180 ${x} ${y})"` : ''}/>`;
    if (r === 14) {
      body = `<circle cx="50" cy="70" r="27" fill="none" stroke="${col}" stroke-opacity=".16" stroke-width="1.2"/>` + pip(50, 70, 40);
    } else if (r >= 11) {
      // face cards: framed panel with a large monogram and mirrored suit marks
      body = `
        <rect x="20" y="24" width="60" height="92" rx="4" fill="${col}" fill-opacity=".06" stroke="${col}" stroke-opacity=".5" stroke-width="1.2"/>
        <rect x="24.5" y="28.5" width="51" height="83" rx="2.5" fill="none" stroke="#c9a24b" stroke-width="1"/>
        <line x1="24.5" y1="70" x2="75.5" y2="70" stroke="#c9a24b" stroke-width=".8" stroke-opacity=".7"/>
        <text x="50" y="62" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-weight="700" font-size="34" fill="${col}">${lab}</text>
        <g transform="rotate(180 50 70)"><text x="50" y="62" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-weight="700" font-size="34" fill="${col}">${lab}</text></g>
        ${pip(36, 41, 11)}${pip(64, 41, 11)}${pip(36, 99, 11, true)}${pip(64, 99, 11, true)}`;
    } else {
      body = PIPS[r].map(([x, y]) => pip(x, y, 19, y > 70)).join('');
    }
    return `<svg viewBox="0 0 100 140" xmlns="http://www.w3.org/2000/svg" aria-label="${lab} of ${SUIT_NAME[s]}" style="fill:${col}">
      <text x="9" y="19" font-family="Fraunces, Georgia, serif" font-weight="700" font-size="${lab.length > 1 ? 15 : 17}" fill="${col}" text-anchor="middle" transform="translate(6 0)">${lab}</text>
      <use href="#sym-${s}" x="6" y="23" width="13" height="13"/>
      <g transform="rotate(180 50 70)">
        <text x="9" y="19" font-family="Fraunces, Georgia, serif" font-weight="700" font-size="${lab.length > 1 ? 15 : 17}" fill="${col}" text-anchor="middle" transform="translate(6 0)">${lab}</text>
        <use href="#sym-${s}" x="6" y="23" width="13" height="13"/>
      </g>
      ${body}
    </svg>`;
  }

  function parse(id) {
    return { r: parseInt(id.slice(0, -1), 10), s: id.slice(-1) };
  }

  /** returns a .card element. opts.down => show back. */
  function el(id, opts) {
    opts = opts || {};
    const d = document.createElement('div');
    d.className = 'card' + (opts.down ? ' down' : '');
    d.dataset.id = id || '';
    const inner = document.createElement('div');
    inner.className = 'inner';
    const front = document.createElement('div');
    front.className = 'front';
    if (id) {
      if (!cache.has(id)) { const c = parse(id); cache.set(id, face(c.r, c.s)); }
      front.innerHTML = cache.get(id);
    }
    const back = document.createElement('div');
    back.className = 'back';
    inner.appendChild(front);
    inner.appendChild(back);
    d.appendChild(inner);
    if (id) d.classList.add('s-' + parse(id).s);
    return d;
  }

  function install() {
    if (document.getElementById('sym-H')) return;
    const w = document.createElement('div');
    w.innerHTML = SPRITE;
    document.body.prepend(w.firstElementChild);
  }

  window.Cards = { el, install, parse, LABEL, SUIT_NAME };
})();
