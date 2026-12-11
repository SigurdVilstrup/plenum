// A neutral agent chat window drawn over the app for agent clips. Only the chat is drawn;
// the tool calls it shows are made for real through `plenum mcp` (see mcp.mjs).
export const CHAT_RECT = [330, 112, 520, 500];

export function chat(page) {
  const ev = (fn, arg) => page.evaluate(fn, arg);
  return {
    async open() {
      await ev(([x, y, w, h]) => {
        document.getElementById('__chat')?.remove();
        const el = document.createElement('div');
        el.id = '__chat';
        el.innerHTML = `
          <style>
            #__chat { position: fixed; left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px; z-index: 2147483000;
              display: flex; flex-direction: column; background: #161719; border: 1px solid #2c2e33; border-radius: 12px;
              box-shadow: 0 28px 70px rgba(0,0,0,.6), 0 2px 8px rgba(0,0,0,.4); font: 13px/1.45 -apple-system, system-ui, sans-serif; color: #e6e7e9; overflow: hidden; }
            #__chat .bar { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid #24262b; color: #9a9ea6; font-size: 12px; }
            #__chat .bar i { width: 8px; height: 8px; border-radius: 50%; background: #3a3c42; }
            #__chat .bar b { margin-left: 6px; font-weight: 500; color: #c9ccd1; }
            #__chat .log { flex: 1; padding: 16px; display: flex; flex-direction: column; gap: 12px; overflow: hidden; }
            #__chat .me { align-self: flex-end; max-width: 82%; background: #262830; border-radius: 10px; padding: 8px 12px; }
            #__chat .ai { color: #c9ccd1; }
            #__chat .tool { display: flex; align-items: center; gap: 10px; border: 1px solid #2a2c31; border-radius: 8px; padding: 8px 10px; background: #1b1c1f; }
            #__chat .tool .src { font-size: 11px; font-weight: 600; color: #8b93e8; }
            #__chat .tool code { font: 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: #e6e7e9; }
            #__chat .tool .args { font: 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: #8b9098; }
            #__chat .tool .st { margin-left: auto; font-size: 12px; color: #8b9098; display: flex; align-items: center; gap: 6px; }
            #__chat .tool .spin { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid #3a3c42; border-top-color: #8b93e8; animation: __spin .8s linear infinite; }
            #__chat .tool.ok .st { color: #4cb782; }
            #__chat .in { margin: 12px; display: flex; align-items: center; gap: 8px; border: 1px solid #2c2e33; border-radius: 10px; padding: 10px 10px 10px 12px; background: #1b1c1f; }
            #__chat .in span { flex: 1; min-height: 19px; color: #e6e7e9; }
            #__chat .in span:empty::before { content: 'Ask the agent…'; color: #6e737a; }
            #__chat .in span.typing::after { content: ''; display: inline-block; width: 1.5px; height: 15px; margin-left: 1px; vertical-align: -2px; background: #e6e7e9; animation: __blink 1s steps(1) infinite; }
            #__chat .in button { width: 26px; height: 26px; border: 0; border-radius: 7px; background: #5e6ad2; color: #fff; display: grid; place-items: center; }
            #__chat .fade { animation: __in .35s ease-out both; }
            @keyframes __spin { to { transform: rotate(360deg); } }
            @keyframes __blink { 50% { opacity: 0; } }
            @keyframes __in { from { opacity: 0; transform: translateY(4px); } }
          </style>
          <div class="bar"><i></i><i></i><i></i><b>Agent</b></div>
          <div class="log"></div>
          <div class="in"><span></span><button type="button" aria-label="Send"><svg width="14" height="14" viewBox="0 0 16 16"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>`;
        document.body.appendChild(el);
      }, CHAT_RECT);
    },
    input: '#__chat .in span',
    sendButton: '#__chat .in button',
    async type(text, delay = 32) {
      await ev(async ([t, d]) => {
        const s = document.querySelector('#__chat .in span');
        s.classList.add('typing');
        for (const ch of t) { s.textContent += ch; await new Promise((r) => setTimeout(r, d + Math.random() * 28)); }
      }, [text, delay]);
    },
    async send() {
      await ev(() => {
        const s = document.querySelector('#__chat .in span');
        const m = document.createElement('div');
        m.className = 'me fade';
        m.textContent = s.textContent;
        document.querySelector('#__chat .log').appendChild(m);
        s.textContent = '';
        s.classList.remove('typing');
      });
    },
    async say(text) {
      await ev((t) => {
        const m = document.createElement('div');
        m.className = 'ai fade';
        m.textContent = t;
        document.querySelector('#__chat .log').appendChild(m);
      }, text);
    },
    // Shows a pending tool call; returns its id for done().
    async tool(name, args) {
      return ev(([n, a]) => {
        const id = `t${document.querySelectorAll('#__chat .tool').length}`;
        const m = document.createElement('div');
        m.className = 'tool fade';
        m.id = id;
        m.innerHTML = `<span class="src">Plenum</span><code>${n}</code><span class="args">${a}</span><span class="st"><i class="spin"></i>running</span>`;
        document.querySelector('#__chat .log').appendChild(m);
        return id;
      }, [name, args]);
    },
    async done(id, label) {
      await ev(([i, l]) => {
        const m = document.getElementById(i);
        m.classList.add('ok');
        m.querySelector('.st').textContent = `✓ ${l}`;
      }, [id, label]);
    },
    close: () => ev(() => document.getElementById('__chat')?.remove()),
  };
}
