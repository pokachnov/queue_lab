import { useEffect, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';

type Item = { key: string; kind: string; message: string; read: boolean; destination: string };
type Props = {
  call: (path: string, method?: string, data?: unknown) => Promise<any>;
  navigate: (destination: string) => void;
};

export default function Notifications({ call, navigate }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [open, setOpen] = useState(false);
  const [alert, setAlert] = useState<Item | null>(null);
  const [error, setError] = useState('');
  const api = useRef(call);
  api.current = call;

  useEffect(() => {
    let active = true;
    let pending = false;
    let previous: Set<string> | undefined;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const { items: list }: {items: Item[]} = await api.current('/notifications');
        if (!active) return;
        const urgent = list.find(item => !item.read && ['queue','offer'].includes(item.kind) && previous && !previous.has(item.key));
        setAlert(old => urgent ?? (list.some(item => item.key === old?.key && !item.read) ? old : null));
        previous = new Set(list.map(item => item.key));
        setItems(list);
        setError('');
      } catch {
        if (active) setError('Не удалось обновить уведомления');
      } finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh,15000);
    document.addEventListener('visibilitychange',refresh);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange',refresh); };
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown',close);
    return () => window.removeEventListener('keydown',close);
  }, [open]);
  const select = async (item: Item) => {
    try {
      await call('/notifications','POST',{key:item.key});
      setItems(current => current.map(row => row.key===item.key ? {...row,read:true} : row));
      setAlert(null);
      setOpen(false);
      navigate(item.destination);
    } catch { setError('Не удалось открыть уведомление'); setOpen(true); }
  };
  const unread = items.filter(item => !item.read).length;
  return <>
    <button className="iconbtn notification-bell" aria-label={`Уведомления, непрочитанных: ${unread}`} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Bell size={18}/>{unread>0 && <small>{unread}</small>}
    </button>
    {open && <div className="modalshade" onClick={e => e.target===e.currentTarget && setOpen(false)}>
      <section className="modal" role="dialog" aria-label="Уведомления">
        <div className="modalhead"><h2>Уведомления</h2><button className="iconbtn" aria-label="Закрыть" onClick={() => setOpen(false)}><X size={18}/></button></div>
        {error && <p role="alert">{error}</p>}
        {!items.length && !error && <p>Пока нет уведомлений.</p>}
        {items.map(item => <button key={item.key} className="notification-row" onClick={() => void select(item)}>
          <span>{item.message}</span>{!item.read && <small>Новое</small>}
        </button>)}
      </section>
    </div>}
    {alert && !open && <div className="toast" role="status"><button className="linkbtn" onClick={() => void select(alert)}>{alert.message}</button><button aria-label="Скрыть" onClick={() => setAlert(null)}><X size={15}/></button></div>}
  </>;
}
