import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MockDef } from '@stubstage/core/format';
import { store } from '../../shared/store';
import '../../shared/theme.css';

/** Placeholder until issue #13. */
function Panel() {
  const [mocks, setMocks] = useState<MockDef[]>([]);
  useEffect(() => void store().read().then((r) => setMocks(r.ok ? r.value.mocks : [])), []);
  return (
    <main>
      <h1>Mocks</h1>
      {mocks.map((m) => (
        <p key={m.id}>
          {m.name}, {m.sequence?.cues.length ?? 0} cues
        </p>
      ))}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Panel />);
