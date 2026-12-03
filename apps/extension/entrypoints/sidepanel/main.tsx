import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Mock } from '@stubstage/core';
import { readMocks } from '../../shared/store';
import '../../shared/theme.css';

/** Placeholder until issue #13. */
function Panel() {
  const [mocks, setMocks] = useState<Mock[]>([]);
  useEffect(() => void readMocks().then(setMocks), []);
  return (
    <main>
      <h1>Mocks</h1>
      {mocks.map((m) => (
        <p key={m.id}>
          {m.match.method} {m.match.path}, {m.cues.length} cues
        </p>
      ))}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Panel />);
