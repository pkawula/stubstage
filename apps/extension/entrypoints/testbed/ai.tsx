import { createRoot } from 'react-dom/client';
import { AiHomeRow } from '../sidepanel/AiParts';
import { AiTab } from '../sidepanel/AiTab';
import '../../shared/theme.css';

// Test build only: the side panel AI tab screens (issues 29, 30), shown here while the tab itself is hidden (until issue 34),
// with the AiHome connection row (issue 30) above them.
const root = document.createElement('div');
document.body.replaceChildren(root);
createRoot(root).render(
  <div className="panel">
    <div className="p-body">
      <AiHomeRow />
      <AiTab />
    </div>
  </div>,
);
