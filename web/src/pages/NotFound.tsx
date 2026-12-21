import { Link } from 'react-router';
import { EmptyState, Panel } from '../components/ui.tsx';

export function NotFound() {
  return (
    <Panel>
      <EmptyState title="Page not found" action={<Link to="/" className="text-xs text-gold hover:text-gold-bright">Back to Mission Control</Link>}>
        This console has no page at this address.
      </EmptyState>
    </Panel>
  );
}
