import { useState } from 'react';
import { HostDashboard } from './components/HostDashboard';
import { MobileReceiver } from './components/MobileReceiver';

function readInitialRoute(): {
  mode: 'host' | 'receiver';
  pairCode: string;
  pairToken: string;
} {
  if (typeof window === 'undefined') {
    return { mode: 'host', pairCode: '', pairToken: '' };
  }
  const params = new URLSearchParams(window.location.search);
  const role = params.get('role');
  const pair = (params.get('pair') || '').replace(/\D/g, '').slice(0, 6);
  const token = params.get('t') || '';

  if (role === 'receiver' || pair.length === 6) {
    return { mode: 'receiver', pairCode: pair, pairToken: token };
  }
  return { mode: 'host', pairCode: '', pairToken: '' };
}

export default function App() {
  const [route, setRoute] = useState(() => readInitialRoute());

  const openReceiverPreview = (code: string, token: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('role', 'receiver');
    if (code) url.searchParams.set('pair', code);
    else url.searchParams.delete('pair');
    if (token) url.searchParams.set('t', token);
    else url.searchParams.delete('t');
    window.history.replaceState({}, '', url.toString());
    setRoute({ mode: 'receiver', pairCode: code, pairToken: token });
  };

  const exitToHost = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('role');
    url.searchParams.delete('pair');
    url.searchParams.delete('t');
    window.history.replaceState({}, '', url.toString());
    setRoute({ mode: 'host', pairCode: '', pairToken: '' });
  };

  if (route.mode === 'receiver') {
    return (
      <MobileReceiver
        initialCode={route.pairCode}
        initialToken={route.pairToken}
        onExitToHost={exitToHost}
      />
    );
  }

  return <HostDashboard onOpenReceiverPreview={openReceiverPreview} />;
}
