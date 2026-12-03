import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../shared/theme.css';

/** Placeholder until issue #14. */
function Popup() {
  const [windowId, setWindowId] = useState<number>();
  useEffect(() => void browser.windows.getCurrent().then((w) => setWindowId(w.id)), []);
  // open() must be called straight from the click, so the window id is ready beforehand.
  const open = () => {
    if (windowId !== undefined) void browser.sidePanel.open({ windowId }).then(() => window.close());
  };
  return (
    <main>
      <h1>Stubstage</h1>
      <button onClick={open}>Open panel</button>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
