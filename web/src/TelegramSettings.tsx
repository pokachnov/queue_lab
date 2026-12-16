import { useEffect, useRef, useState } from 'react';
import { BellRing, BookOpen, CalendarDays, CalendarSync, CheckCircle2, Clock3, ClipboardCheck, FilePenLine, ListChecks, MessageCircle, RefreshCw, Send, Users } from 'lucide-react';
import './telegram.css';

const options = {
  today: [CalendarDays, 'План на день', 'Напоминание в 09:00 по Москве или за час до ранней защиты.'],
  published: [BookOpen, 'Новая запись', 'В вашей группе открылась запись на защиту.'],
  queue: [BellRing, 'Очередь', 'Перед вами один человек или пришла ваша очередь.'],
  offer: [Clock3, 'Лист ожидания', 'Для вас освободилось место.'],
  shift: [CalendarSync, 'Изменения расписания', 'Время изменилось или защиту отменили.'],
  revision: [FilePenLine, 'Доработка', 'Комментарий преподавателя о том, что исправить.'],
  result: [ClipboardCheck, 'Результат защиты', 'Преподаватель отметил сдачу или пропуск.'],
  decision: [MessageCircle, 'Ответ на заявку', 'Преподаватель рассмотрел заявку на вступление.'],
  requests: [Users, 'Заявки в группы', 'Студенты ждут вашего решения.'],
  summary: [ListChecks, 'Итоги защиты', 'Сколько студентов сдали работу, получили доработку или пропустили защиту.'],
} as const;

type Kind = keyof typeof options;
type Settings = { enabled: boolean; linked: boolean; kinds?: Kind[]; muted?: Kind[] };
type Props = { call: (path: string, method?: string, data?: unknown) => Promise<any> };

export default function TelegramSettings({ call }: Props) {
  const [state, setState] = useState<Settings>();
  const [link, setLink] = useState<{ url: string; deadline: number }>();
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState('');
  const version = useRef(0);
  const writing = useRef(false);
  const remaining = link ? Math.max(0, Math.ceil((link.deadline - now) / 1000)) : 0;

  useEffect(() => {
    if (!link || !remaining) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [link, !!remaining]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(''), 2500);
    return () => clearTimeout(timer);
  }, [saved]);

  useEffect(() => {
    async function load() {
      if (writing.current || document.hidden) return;
      setNow(Date.now());
      const request = ++version.current;
      try {
        const result: Settings = await call('/telegram');
        if (request !== version.current) return;
        setState(result);
        if (result.linked) setLink(undefined);
        else setConfirm(false);
        setError('');
      } catch {
        if (request === version.current) setError('Не удалось загрузить настройки Telegram.');
      }
    }
    void load();
    const poll = window.setInterval(load, link ? 3000 : 10000);
    document.addEventListener('visibilitychange', load);
    return () => {
      version.current++;
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', load);
    };
  }, [link]);

  async function change(action: 'link' | 'unlink' | Kind) {
    if (writing.current) return;
    writing.current = true;
    version.current++;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      if (action === 'unlink') {
        await call('/telegram', 'DELETE');
        setState({ enabled: !!state?.enabled, linked: false });
        setConfirm(false);
      } else if (action === 'link') {
        const start = Date.now();
        const result = await call('/telegram', 'POST');
        setNow(Date.now());
        setLink({ url: result.url, deadline: start + (result.expires_in ?? 600) * 1000 });
      } else {
        const enabled = state?.muted?.includes(action) ?? false;
        setState(await call('/telegram', 'PATCH', {kind: action, enabled}));
        setSaved('Настройки сохранены');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить изменения.');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const staff = state?.kinds?.includes('requests');
  return <section className="tg-settings" aria-label="Уведомления в Telegram">
    <div className="tg-heading">
      <span className="tg-icon"><Send size={21} aria-hidden="true" /></span>
      <div><h3>Уведомления в Telegram</h3><span className="muted">@queue_lab_hse_bot</span></div>
      {state?.linked && <span className="tg-connected" role="status"><CheckCircle2 size={16}/> Telegram подключён</span>}
    </div>
    {error && <p role="alert">{error}</p>}
    {state && !state.enabled && <p className="muted">Бот ещё не настроен на сервере.</p>}
    {state?.enabled && !state.linked && (!link ? <>
      <p className="muted">Получайте напоминания о защитах и изменениях расписания в личном чате.</p>
      <button className="tg-primary" disabled={busy} onClick={() => change('link')}><Send size={16}/>Подключить Telegram</button>
    </> : <>
      <div className="tg-actions">
        {remaining > 0 && <a className="tg-primary" href={link.url} target="_blank" rel="noreferrer"><Send size={17}/>Открыть Telegram</a>}
        <button className={remaining ? 'secondary' : 'tg-primary'} disabled={busy} onClick={() => change('link')}><RefreshCw size={15}/>Обновить ссылку</button>
      </div>
      {remaining ? <div className="tg-hint">
        <span>Нажмите <b>Start</b> в боте для подключения.</span>
        <span role="timer"><Clock3 size={14}/> Ссылка действует ещё {String(Math.floor(remaining/60)).padStart(2,'0')}:{String(remaining%60).padStart(2,'0')}</span>
      </div> : <p role="status">Срок действия ссылки истёк. Обновите её для подключения.</p>}
    </>)}
    {state?.linked && <>
      <div className="tg-label"><strong>Какие уведомления получать</strong><small role="status">{saved}</small></div>
      <div className="tg-options">
        {state.kinds?.map(kind => {
          const [Icon, label, hint] = options[kind];
          const enabled = !state.muted?.includes(kind);
          return <button key={kind} role="switch" aria-checked={enabled} aria-label={label}
            disabled={busy} onClick={() => change(kind)}>
            <Icon size={18} aria-hidden="true"/>
            <span>{label}<small>{staff && kind === 'queue' ? 'Кто сейчас на очереди в вашей группе.' : hint}</small></span>
            <i aria-hidden="true"/>
          </button>;
        })}
      </div>
      {confirm ? <div className="tg-actions">
        <span>Отключить бота и сбросить настройки?</span>
        <button className="secondary" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
        <button className="secondary" disabled={busy} onClick={() => change('unlink')}>Да, отключить</button>
      </div> : <button className="tg-unlink" disabled={busy} onClick={() => setConfirm(true)}>Отключить Telegram</button>}
    </>}
  </section>;
}
