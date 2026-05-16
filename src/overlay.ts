export const OVERLAY_INIT_SCRIPT = `
(() => {
  if (window.__rcInstalled) return;
  window.__rcInstalled = true;

  const css = \`
    @keyframes rc-pulse {
      0%   { box-shadow: 0 0 0 0 rgba(99,102,241,0.55), 0 0 0 0 rgba(99,102,241,0.35); }
      70%  { box-shadow: 0 0 0 12px rgba(99,102,241,0), 0 0 0 24px rgba(99,102,241,0); }
      100% { box-shadow: 0 0 0 0 rgba(99,102,241,0),   0 0 0 0 rgba(99,102,241,0); }
    }
    .rc-highlight {
      outline: 2px solid rgba(99,102,241,0.95) !important;
      outline-offset: 3px !important;
      border-radius: 6px;
      animation: rc-pulse 1.4s ease-out infinite;
    }
    #rc-cursor {
      position: fixed;
      top: 0; left: 0;
      width: 24px; height: 24px;
      pointer-events: none;
      z-index: 2147483647;
      transition: transform 600ms cubic-bezier(0.22, 1, 0.36, 1);
      will-change: transform;
    }
    #rc-cursor svg { display: block; filter: drop-shadow(0 1px 2px rgba(0,0,0,0.5)); }
    #rc-caption {
      position: fixed;
      bottom: 36px;
      left: 50%;
      transform: translateX(-50%) translateY(8px);
      background: rgba(15, 17, 26, 0.93);
      color: #fafafa;
      font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif;
      font-size: 15px;
      font-weight: 500;
      letter-spacing: 0.01em;
      padding: 11px 20px;
      border-radius: 12px;
      max-width: 70%;
      text-align: center;
      pointer-events: none;
      z-index: 2147483646;
      opacity: 0;
      transition: opacity 220ms ease, transform 220ms ease;
      backdrop-filter: blur(10px);
      box-shadow: 0 8px 28px rgba(0,0,0,0.45);
    }
    #rc-caption.rc-show { opacity: 1; transform: translateX(-50%) translateY(0); }
  \`;

  const cursorSvg = \`
    <svg width="24" height="24" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M2 2 L2 16 L6.5 12 L9 18 L11.5 17 L9 11 L15 11 Z" fill="white" stroke="black" stroke-width="1.4" stroke-linejoin="round"/>
    </svg>
  \`;

  const install = () => {
    if (document.getElementById('rc-style')) return;

    const style = document.createElement('style');
    style.id = 'rc-style';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);

    const cursor = document.createElement('div');
    cursor.id = 'rc-cursor';
    cursor.innerHTML = cursorSvg;

    const caption = document.createElement('div');
    caption.id = 'rc-caption';

    document.body.appendChild(cursor);
    document.body.appendChild(caption);

    let cursorX = 100, cursorY = 100;
    cursor.style.transform = \`translate(\${cursorX}px, \${cursorY}px)\`;

    const root = document.getElementById('root');

    window.__rc = {
      setCursor(x, y) {
        cursorX = x; cursorY = y;
        cursor.style.transform = \`translate(\${x}px, \${y}px)\`;
      },
      highlight(el) { if (el && el.classList) el.classList.add('rc-highlight'); },
      unhighlight(el) { if (el && el.classList) el.classList.remove('rc-highlight'); },
      caption(text) {
        caption.textContent = text;
        requestAnimationFrame(() => caption.classList.add('rc-show'));
      },
      hideCaption() { caption.classList.remove('rc-show'); },
      zoomTo(el, scale, durationMs) {
        if (!root || !el) return;
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        root.style.willChange = 'transform';
        root.style.transformOrigin = cx + 'px ' + cy + 'px';
        root.style.transition = 'transform ' + durationMs + 'ms cubic-bezier(0.22, 1, 0.36, 1)';
        root.style.transform = 'scale(' + scale + ')';
      },
      zoomOut(durationMs) {
        if (!root) return;
        root.style.transition = 'transform ' + durationMs + 'ms cubic-bezier(0.22, 1, 0.36, 1)';
        root.style.transform = 'scale(1)';
      },
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install);
  } else if (document.body) {
    install();
  } else {
    document.addEventListener('DOMContentLoaded', install);
  }
})();
`;
