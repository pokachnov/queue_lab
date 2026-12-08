import { useEffect, useState } from 'react';

type Props = { call: (path: string, method?: string) => Promise<any> };

export default function TelegramSettings({ call }: Props) {
  const [state, setState] = useState<{enabled:boolean; linked:boolean}>();
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active=true;
    const load=async () => {
      try {
        const result=await call('/telegram');
        if (active) { setState(result); if(result.linked) setUrl(''); setError(''); }
      } catch { if(active) setError('Не удалось получить настройки Telegram'); }
    };
    void load();
    const timer=window.setInterval(load,10000);
    return () => { active=false; window.clearInterval(timer); };
  }, []);
  async function change() {
    setBusy(true);
    try {
      if(state?.linked){ await call('/telegram','DELETE'); setState({...state,linked:false}); setUrl(''); }
      else { const result=await call('/telegram','POST'); setUrl(result.url); }
      setError('');
    } catch { setError('Не удалось изменить подключение'); }
    finally { setBusy(false); }
  }
  return <section>
    <h3>Уведомления в Telegram</h3>
    {error && <p role="alert">{error}</p>}
    {state && <><p className="muted">{state.linked ? 'Аккаунт привязан. Виды уведомлений доступны в боте по команде /settings.' :
      state.enabled ? 'Получайте уведомления в личном чате с @queue_lab_hse_bot.' : 'Бот ещё не настроен на сервере.'}</p>
    {(state.enabled || state.linked) && <button className="secondary" disabled={busy} onClick={change}>
      {state.linked ? 'Отключить Telegram' : url ? 'Обновить ссылку' : 'Подключить Telegram'}
    </button>}
    {url && <p><a href={url} target="_blank" rel="noreferrer">Открыть бота и нажать Start</a> · ссылка действует 10 минут</p>}
    </>}
  </section>;
}
