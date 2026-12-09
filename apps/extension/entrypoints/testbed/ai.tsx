import { createRoot } from 'react-dom/client';
import { AiTab } from '../sidepanel/AiTab';
import '../../shared/theme.css';

// Test build only: the side panel AI tab screens (issue 29), shown here while the tab itself is hidden (until issue 34).
const root = document.createElement('div');
document.body.replaceChildren(root);
createRoot(root).render(
  <div className="panel">
    <div className="p-body">
      <AiTab />
    </div>
  </div>,
);
