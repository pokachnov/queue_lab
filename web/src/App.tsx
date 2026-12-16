import { Gradebook, Invite } from './GroupTools';
import { Fragment } from 'react';
import TelegramSettings from './TelegramSettings';
import Landing, { SocialLinks } from './Landing';
import Notifications from './Notifications';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Activity,
  ArrowRight,
  BookOpen,
  CalendarDays,
  Check,
  Clock3,
  Globe,
  Home,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';

type Role = 'student' | 'teacher' | 'admin';
type Page = 'overview' | 'schedule' | 'groups' | 'students' | 'settings';
type Modal = '' | 'register' | 'group' | 'session' | 'join' | 'subject' | 'requests' | 'roster' | 'invite' | 'grades' | 'cancel';

type User = {
  id: string;
  name: string;
  role: Role;
  email?: string;
};

export type Group = {
  id: string;
  name: string;
  subject: string;
  teacher: string;
  subject_id: string;
  teacher_id?: string;
};

const joinLabels = {
  available: 'Подать заявку',
  rejected: 'Подать повторно',
  pending: 'Заявка на рассмотрении',
  active: 'Вы в группе',
  subject_taken: 'Вы в другой группе по этому предмету',
};
type DiscoverableGroup = Group & { status: keyof typeof joinLabels };

type Slot = {
  position: number;
  slot_id: string;
  student_id: string;
  student: string;
  starts_at: string;
  ends_at: string;
  booked_for?: string;
  reserved?: boolean;
  offered?: boolean;
  feedback?: string;
  status: 'available' | 'booked' | 'passed' | 'skipped' | 'revision' | 'closed';
};

export type Session = {
  slot_minutes?: number;
  stream_capacity?: number;
  id: string;
  group_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  slots: Slot[];
  waiting?: boolean;
};

export type Membership = {
  student_id: string;
  name: string;
  email: string;
  status: 'pending' | 'active' | 'rejected';
  group_id: string;
  group_name: string;
};

type Subject = { id: string; name: string };
type AdminUser = User & { email: string };

const API = '/api';
const mobileSidebar = '(max-width: 600px)';

const pageLabels: Record<Page, string> = {
  overview: 'Обзор',
  schedule: 'Расписание',
  groups: 'Мои группы',
  students: 'Участники',
  settings: 'Настройки',
};

function readStoredUser(): User | null {
  try {
    const value = localStorage.getItem('user');
    return value ? (JSON.parse(value) as User) : null;
  } catch {
    return null;
  }
}

type ScheduleData = {
  title: string; group_id: string; starts_at: string; ends_at?: string;
  slot_minutes?: number; stream_capacity?: number; repeat?: number; weeks?: number;
};
type ScheduleTemplate = { id: string; name: string; settings: ScheduleData };

function moscowInput(value: string) {
  return new Date(Date.parse(value) + 3 * 3600000).toISOString().slice(0,16);
}

function scheduleFields(data: ScheduleData): Record<string,string> {
  return {
    title: data.title, group_id: data.group_id,
    starts_at: moscowInput(data.starts_at), slot_minutes: String(data.slot_minutes ?? 20),
    mode: data.stream_capacity ? 'streams' : 'standard',
    capacity: String(data.stream_capacity || 5),
    end_time: data.ends_at ? moscowInput(data.ends_at).slice(11) : '',
    frequency: (data.repeat ?? 1) > 1 ? String(data.weeks || 1) : '',
    repeat: String(data.repeat || 1),
  };
}

function App() {
  const [session, setSession] = useState(() => {
    localStorage.removeItem('token');
    return localStorage.getItem('session') ?? '';
  });
  const invite = useRef(new URLSearchParams(location.search).get('join'));
  const [landingOpen, setLandingOpen] = useState(!session && !invite.current);
  const [user, setUser] = useState<User | null>(readStoredUser);
  const [projectorId, setProjectorId] = useState('');
  const [scheduleUpdated, setScheduleUpdated] = useState(0);
  const [page, setPage] = useState<Page>('overview');
  const [showArchive, setShowArchive] = useState(false);
  const archiveVisible = page === 'schedule' && showArchive;
  const [groups, setGroups] = useState<Group[]>([]);
  const [discoverableGroups, setDiscoverableGroups] = useState<DiscoverableGroup[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') ?? 'light');
  const [notice, setNotice] = useState('');
  const [modal, setModal] = useState<Modal>('');
  const [navOpen, setNavOpen] = useState(() => window.innerWidth > 600);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  const scheduleRequest = useRef(0);
  const [form, setForm] = useState<Record<string, string>>({ slot_minutes: '20' });

  const call = async (path: string, method = 'GET', data?: unknown): Promise<any> => {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-QueueLab-Session': 'browser',
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const result = await response.json().catch(() => ({}));
    if (session && localStorage.getItem('session') !== session) {
      throw new Error('Сеанс завершён');
    }
    if (!response.ok) {
      if (response.status === 401) {
        setLandingOpen(false);
        localStorage.removeItem('session');
        localStorage.removeItem('user');
        setSession('');
        setUser(null);
      }
      throw new Error(result.error || 'Не удалось выполнить запрос');
    }
    return result;
  };

  const refreshSessions = async () => {
    const request = ++scheduleRequest.current;
    const result = await call('/sessions');
    if (request === scheduleRequest.current) {
      setSessions(result.sessions ?? []);
      setScheduleUpdated(Date.now());
    }
  };

  const refresh = async () => {
    if (!session) return;

    setLoading(true);
    try {
      const currentUser: User = await call('/me');
      setUser(currentUser);
      localStorage.setItem('user', JSON.stringify(currentUser));
      const [groupResult] = await Promise.all([
        call('/groups'),
        refreshSessions(),
      ]);
      const nextGroups: Group[] = groupResult.groups ?? [];
      setGroups(nextGroups);

      const subjectResult = await call('/subjects');
      setSubjects(subjectResult.subjects ?? []);

      if (currentUser.role === 'admin') {
        const userResult = await call('/admin/users');
        setUsers(userResult.users ?? []);
      } else {
        setUsers([]);
      }

      if (currentUser.role === 'teacher' || currentUser.role === 'admin') {
        const memberResults = await Promise.all(
          nextGroups.map((group) => call(`/groups/${group.id}/memberships`)),
        );
        setMemberships(
          memberResults.flatMap((result: any, index: number) =>
            (result.members ?? []).map((member: Omit<Membership, 'group_id' | 'group_name'>) => ({
              ...member,
              group_id: nextGroups[index].id,
              group_name: nextGroups[index].name,
            })),
          ),
        );
      } else {
        setMemberships([]);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Ошибка загрузки данных');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);

  useEffect(() => {
    const mobile = window.matchMedia(mobileSidebar);
    const closeOnMobile = () => {
      if (mobile.matches) setNavOpen(false);
    };
    mobile.addEventListener('change', closeOnMobile);
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => {
      mobile.removeEventListener('change', closeOnMobile);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    void refresh();
    // Refresh data when the active account or its role changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, user?.role]);

  useEffect(() => {
    if (!session || (page !== 'overview' && page !== 'schedule')) return;
    let busy = false;
    let active = true;
    const update = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        await refreshSessions();
      } catch (error) {
        if (active && localStorage.getItem('session') === session) {
          setNotice(error instanceof Error ? error.message : 'Ошибка обновления расписания');
        }
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(update, 15000);
    document.addEventListener('visibilitychange', update);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [session, page]);

  const stats = useMemo(
    () => ({
      groups: groups.length,
      sessions: sessions.filter((session) => Date.parse(session.ends_at) > now).length,
      places: sessions.flatMap((session) => session.slots)
        .filter((slot) => slot.status === 'available' && !slot.reserved && Date.parse(slot.starts_at) >= now).length,
    }),
    [groups, sessions, now],
  );

  const filteredGroups = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase('ru');
    if (!normalizedQuery) return groups;
    return groups.filter((group) =>
      `${group.name} ${group.subject} ${group.teacher}`.toLocaleLowerCase('ru').includes(normalizedQuery),
    );
  }, [groups, query]);

  const filteredSessions = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase('ru');
    return sessions.filter((session) => {
      const ended = Date.parse(session.ends_at) <= now;
      if (ended !== archiveVisible) return false;
      if (!normalizedQuery) return true;
      const group = groups.find((item) => item.id === session.group_id);
      return `${session.title} ${group?.name ?? ''} ${group?.subject ?? ''}`
        .toLocaleLowerCase('ru')
        .includes(normalizedQuery);
    });
  }, [groups, query, sessions, archiveVisible, now]);

  const nearest = sessions.flatMap(session => {
    const index = session.slots.findIndex(slot => slot.student_id === user?.id && slot.status === 'booked');
    return index >= 0 && Date.parse(session.stream_capacity ? session.slots[index].ends_at : session.ends_at) > now
      ? [{ session, slot: session.slots[index], ahead: session.slots.slice(0, index).filter(slot => slot.status === 'booked').length }]
      : [];
  }).sort((a, b) => Date.parse(a.slot.starts_at) - Date.parse(b.slot.starts_at))[0];

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'Europe/Moscow',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(new Date(value));

  const formatTime = (value: string) =>
    new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'Europe/Moscow',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));

  const runAction = async (action: () => Promise<unknown>, successMessage = 'Готово') => {
    try {
      await action();
      setNotice(successMessage);
      setModal('');
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось выполнить действие');
    }
  };

  const saveAuth = (result: { user: User }) => {
    const marker = crypto.getRandomValues(new Uint32Array(4)).join('-');
    localStorage.setItem('session', marker);
    localStorage.setItem('user', JSON.stringify(result.user));
    setSession(marker);
    setUser(result.user);
    setModal('');
    setNotice('');
    setForm({});
  };

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      saveAuth(await call('/auth/login', 'POST', form));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось войти');
    }
  };

  const handleRegister = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      saveAuth(await call('/auth/register', 'POST', form));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось зарегистрироваться');
    }
  };

  const signOut = async () => {
    try {
      await call('/auth/logout', 'POST');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось выйти');
      return;
    }
    localStorage.removeItem('session');
    localStorage.removeItem('user');
    setSession('');
    setUser(null);
    setGroups([]);
    setSessions([]);
    setMemberships([]);
    setUsers([]);
    setSubjects([]);
    setDiscoverableGroups([]);
    setPage('overview');
    setQuery('');
    setModal('');
    setForm({});
    setNotice('');
  };

  const navigateSidebar = (destination: Page) => {
    setPage(destination);
    if (window.matchMedia(mobileSidebar).matches) setNavOpen(false);
  };

  useEffect(() => {
    if (!session || !user || !invite.current) return;
    const groupId = invite.current;
    invite.current = null;
    const url = new URL(location.href);
    url.searchParams.delete('join');
    history.replaceState(history.state, '', url);
    setPage('groups');
    if (user.role === 'student') void openJoinDialog(groupId);
    else setNotice('Заявку на вступление можно подать из аккаунта студента.');
  }, [session, user?.role]);

  const openJoinDialog = async (groupId?: string) => {
    setDiscoverableGroups([]);
    setModal('join');
    try {
      const result = await call('/discover/groups');
      const list: DiscoverableGroup[] = result.groups ?? [];
      const matches = groupId ? list.filter(g => g.id === groupId) : list;
      if (groupId && !matches.length) {
        setModal('');
        setNotice('Группа по ссылке не найдена.');
      } else setDiscoverableGroups(matches);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось загрузить группы');
    }
  };

  const updateForm = (key: string, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  if (projectorId) {
    const allowed = session && (user?.role === 'admin' || user?.role === 'teacher');
    const defence = allowed ? sessions.find(item => item.id === projectorId) : undefined;
    const ended = defence && Date.parse(defence.ends_at) <= now;
    const bookings = ended ? [] : defence?.slots.filter(slot => slot.status === 'booked') ?? [];
    const current = bookings[0] && Date.parse(bookings[0].starts_at) <= now ? bookings[0] : undefined;
    const next = bookings[current ? 1 : 0];
    return (
      <main className="projector">
        <header><h1>{defence?.title ?? 'Защита недоступна'}</h1>
          <button className="secondary" onClick={() => setProjectorId('')}>Выйти из проектора</button>
        </header>
        {defence && (ended ? <h2>Защита завершена</h2> : defence.stream_capacity ? <>
          {['Текущий поток', 'Следующий поток'].map((label, index) => {
            const first = defence.slots.find(slot => index ? Date.parse(slot.starts_at) > now :
              Date.parse(slot.starts_at) <= now && Date.parse(slot.ends_at) > now);
            const numbers = bookings.filter(slot => slot.starts_at === first?.starts_at).map(slot => '№' + (slot.position + 1));
            return <section key={label}><h2>{label}</h2>
              <strong>{first ? formatTime(first.starts_at) + ' – ' + formatTime(first.ends_at) : '—'}</strong>
              {first && <p>{numbers.join(', ') || 'Нет записей'}</p>}
            </section>;
          })}
        </> : <>
          <section><h2>Текущий слот</h2>
            <strong>{current ? `Запись №${current.position + 1}` : 'Ожидание'}</strong>
            {current && <p>{formatTime(current.starts_at)} — {formatTime(current.ends_at)}</p>}
          </section>
          <section><h2>Следующий участник</h2>
            <strong>{next ? `Запись №${next.position + 1}` : 'Пока нет записей'}</strong>
            {next && <p>{formatTime(next.starts_at)} — {formatTime(next.ends_at)}
              {next.booked_for && next.booked_for !== next.starts_at && ` (ранее ${formatTime(next.booked_for)})`}</p>}
          </section>
        </>)}
        {defence && <small>Москва · Обновлено {formatTime(new Date(scheduleUpdated).toISOString())}
          {now - scheduleUpdated > 45000 && ' · Данные устарели'}</small>}
      </main>
    );
  }
  const themeButton = (
    <button
      className="iconbtn"
      onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
      aria-label={theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему'}
    >
      {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
    </button>
  );

  const goHome = () => {
    setNotice('');
    setForm({});
    setModal('');
    if (window.matchMedia(mobileSidebar).matches) setNavOpen(false);
    setLandingOpen(true);
    window.scrollTo(0, 0);
  };

  if (landingOpen) {
    return <Landing signedIn={Boolean(session)} themeButton={themeButton} onStart={register => {
      if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
      setModal(!session && register ? 'register' : '');
      setLandingOpen(false);
      window.scrollTo(0, 0);
    }} />;
  }

  if (!session) {
    const isRegistering = modal === 'register';
    return (
      <div className="authpage">
        <button className="authbrand back-home" onClick={goHome}>← На главную</button>

        <div className="authcard">
          <div className="eyebrow">ЛАБОРАТОРНЫЕ · ОЧЕРЕДЬ</div>
          <h1>{isRegistering ? 'Создать аккаунт' : 'С возвращением'}</h1>
          <p className="muted">
            {isRegistering
              ? 'Запишитесь на защиту лабораторной работы.'
              : 'Войдите, чтобы продолжить работу.'}
          </p>

          <form onSubmit={isRegistering ? handleRegister : handleLogin} className="authform">
            {isRegistering && (
              <label>
                Имя и фамилия
                <input
                  required
                  minLength={2}
                  placeholder="Алексей Иванов"
                  value={form.name ?? ''}
                  onChange={(event) => updateForm('name', event.target.value)}
                />
              </label>
            )}
            <label>
              Электронная почта
              <input
                required
                type="email"
                placeholder="you@university.ru"
                value={form.email ?? ''}
                onChange={(event) => updateForm('email', event.target.value)}
              />
            </label>
            <label>
              Пароль
              <input
                required
                type="password"
                minLength={8}
                placeholder="Не менее 8 символов"
                value={form.password ?? ''}
                onChange={(event) => updateForm('password', event.target.value)}
              />
            </label>
            <button className="primary full" type="submit">
              {isRegistering ? 'Зарегистрироваться' : 'Войти'}
              <ArrowRight size={17} />
            </button>
          </form>

          <button
            className="textbutton"
            type="button"
            onClick={() => {
              setNotice('');
              setForm({});
              setModal(isRegistering ? '' : 'register');
            }}
          >
            {isRegistering ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Зарегистрироваться'}
          </button>
          <SocialLinks/>
          {notice && <Notice message={notice} onClose={() => setNotice('')} />}
        </div>

        <div className="authfoot">Слоты и расписание защит · UTC+3</div>
      </div>
    );
  }

  const navItems: { id: Page; label: string; icon: typeof Home }[] = [
    { id: 'overview', label: pageLabels.overview, icon: Home },
    { id: 'schedule', label: pageLabels.schedule, icon: CalendarDays },
    { id: 'groups', label: pageLabels.groups, icon: BookOpen },
    ...(user?.role !== 'student'
      ? [{ id: 'students' as Page, label: pageLabels.students, icon: Users }]
      : []),
  ];

  const pendingRequests = memberships.filter((membership) => membership.status === 'pending');

  return (
    <div className="app">
      <aside id="sidebar" className={`sidebar ${navOpen ? '' : 'closed'}`}>
        <div className="brand">
          <button
            className="iconbtn collapse"
            onClick={() => setNavOpen(!navOpen)}
            aria-label={navOpen ? 'Свернуть меню' : 'Развернуть меню'}
            aria-expanded={navOpen}
            aria-controls="sidebar"
          >
            {navOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </button>
          {navOpen && <span>queue<span className="orange">lab</span></span>}
        </div>

        <div className="workspace">
          <div className="avatar orangebg">{user?.name?.[0]}</div>
          {navOpen && (
            <div className="workspacecopy">
              <b>{user?.name}</b>
              <small>{roleLabel(user?.role)}</small>
            </div>
          )}
        </div>

        <div className="navlabel" aria-hidden={!navOpen}>
          РАБОЧЕЕ ПРОСТРАНСТВО
        </div>
        <nav aria-label="Основное меню">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              className={`navitem ${page === id ? 'selected' : ''}`}
              onClick={() => navigateSidebar(id)}
              aria-label={label}
              aria-current={page === id ? 'page' : undefined}
              key={id}
            >
              <Icon size={17} />
              {navOpen && <span>{label}</span>}
              {id === 'schedule' && navOpen && <span className="navcount">{stats.sessions}</span>}
            </button>
          ))}
        </nav>

        <div className="sidebottom">
          <button className="navitem" onClick={goHome} aria-label="На главную" title="На главную">
            <Globe size={17} />{navOpen && <span>На главную</span>}
          </button>
          <button className={`navitem ${page === 'settings' ? 'selected' : ''}`} onClick={() => navigateSidebar('settings')} aria-label="Настройки" aria-current={page === 'settings' ? 'page' : undefined}>
            <Settings size={17} />{navOpen && <span>Настройки</span>}
          </button>
          <button className="navitem" onClick={signOut} aria-label="Выйти">
            <LogOut size={17} />{navOpen && <span>Выйти</span>}
          </button>
        </div>
      </aside>

      {navOpen && (
        <button
          className="navbackdrop"
          aria-label="Закрыть меню"
          onClick={() => setNavOpen(false)}
        />
      )}

      <main className="main">
        <header className="topbar">
          <div className="crumb">
            <button className="iconbtn mobilemenu" onClick={() => setNavOpen(!navOpen)} aria-label="Меню" aria-expanded={navOpen} aria-controls="sidebar">
              <Menu size={19} />
            </button>
            <span>Рабочее пространство</span>
            <span className="slash">/</span>
            <b>{pageLabels[page]}</b>
          </div>
          <div className="topactions">
            <Notifications key={session} call={call} navigate={destination => {
              setQuery('');
              setPage(destination === 'requests' || destination === 'groups' ? 'groups' : 'schedule');
              setShowArchive(destination === 'archive');
              if (destination === 'requests') setModal('requests');
              void refresh();
            }} />
            <label className="search" hidden={page === 'settings' || page === 'students'}>
              <Search size={16} />
              <input
                type="search"
                aria-label="Поиск групп и защит"
                placeholder="Поиск групп и защит…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            {themeButton}
            <div className="avatar bluebg">{user?.name?.[0]}</div>
          </div>
        </header>

        <div className="content">
          <div className="welcome">
            <div>
              <div className="eyebrow">{new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}</div>
              <h1>
                {page === 'overview'
                  ? <>Добрый день, {user?.name?.split(' ')[0]} <span className="wave">✳</span></>
                  : pageLabels[page]}
              </h1>
              <p className="muted">
                {page === 'overview' && 'Ближайшие защиты и свободные места.'}
                {page === 'schedule' && 'Время защит и запись на свободные слоты.'}
                {page === 'groups' && 'Учебные группы по предметам.'}
                {page === 'students' && 'Пользователи и заявки на вступление.'}
              </p>
            </div>
            {page !== 'settings' && (
              <button
                className="primary"
                onClick={() => {
                  if (user?.role === 'student') {
                    void openJoinDialog();
                  } else {
                    setForm({ slot_minutes: '20' });
                    setModal(page === 'groups' || !groups.length ? 'group' : 'session');
                  }
                }}
              >
                <Plus size={17} />
                {user?.role === 'student'
                  ? 'Вступить в группу'
                  : `Создать ${page === 'groups' || !groups.length ? 'группу' : 'защиту'}`}
              </button>
            )}
          </div>

          {page === 'overview' && user?.role === 'student' && nearest && (
            <section className="panel nearest">
              <h2>Моя ближайшая защита</h2>
              <strong>{groups.find(group => group.id === nearest.session.group_id)?.subject} · {nearest.session.title}</strong>
              <p>{formatDate(nearest.slot.starts_at)} · {formatTime(nearest.slot.starts_at)} МСК {nearest.session.stream_capacity ? `· Поток до ${formatTime(nearest.slot.ends_at)}` : `· Перед вами: ${nearest.ahead}`}</p>
              {nearest.slot.booked_for && formatTime(nearest.slot.booked_for) !== formatTime(nearest.slot.starts_at) &&
                <p>Было {formatTime(nearest.slot.booked_for)} → стало {formatTime(nearest.slot.starts_at)}</p>}
            </section>
          )}
          <div className="stats">
            <Stat label="МОИ ГРУППЫ" value={stats.groups} detail="Активные предметы" icon={<BookOpen size={16} />} />
            <Stat label="ЗАЩИТЫ" value={stats.sessions} detail="Запланировано" icon={<CalendarDays size={16} />} />
            <Stat label="СВОБОДНЫЕ СЛОТЫ" value={stats.places} detail="Можно записаться" icon={<Activity size={16} />} highlight />
          </div>

          {page === 'settings' ? (
            <section className="panel settingspanel">
              <h3>Настройки интерфейса</h3>
              <p className="muted">Выберите удобное оформление. Время расписания отображается по Москве (UTC+3).</p>
              <button className="secondary" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
                {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
                {theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему'}
              </button>
              <TelegramSettings key={session} call={call} />
            </section>
          ) : (
            <>
              <div className="sectionhead">
                <div>
                  <h2>{page === 'groups' ? 'Группы и предметы' : page === 'students' ? 'Участники' : archiveVisible ? 'Завершённые защиты' : 'Ближайшие защиты'}</h2>
                  <p className="muted">
                    {page === 'groups'
                      ? 'Группы, в которых вы участвуете или ведёте занятия'
                      : page === 'students'
                        ? 'Пользователи и заявки на вступление'
                        : archiveVisible ? 'Прошедшие занятия' : 'Текущие и предстоящие занятия'}
                  </p>
                </div>
                {page === 'schedule' && (
                  <button className="linkbtn" aria-pressed={showArchive} onClick={() => setShowArchive(!showArchive)}>
                    {showArchive ? 'К текущим защитам' : 'Архив защит'}
                  </button>
                )}
                {page === 'groups' && user?.role !== 'student' && (
                  <div className="group-actions">
                    <button className="secondary" disabled={loading} onClick={() => setModal('roster')}>Состав групп</button>
                    <button className="secondary" onClick={() => setModal('requests')}>Заявки на вступление ({pendingRequests.length})</button>
                  </div>
                )}
                <button className="linkbtn" onClick={() => setPage(page === 'schedule' ? 'overview' : 'schedule')}>
                  {page === 'schedule' ? 'К обзору' : 'Смотреть расписание'} <ArrowRight size={15} />
                </button>
              </div>

              {page === 'students' && user?.role === 'admin' ? (
                <AdminPanel
                  users={users}
                  subjects={subjects}
                  onRoleChange={(userId, role) =>
                    void runAction(() => call('/admin/role', 'POST', { user_id: userId, role }), 'Роль обновлена')
                  }
                  onAddSubject={() => { setForm({}); setModal('subject'); }}
                />
              ) : page === 'students' && user?.role === 'teacher' ? (
                <div className="panel">
                  <h3>Заявки на вступление</h3>
                  {pendingRequests.length === 0 ? (
                    <p className="muted">Новых заявок пока нет.</p>
                  ) : pendingRequests.map((request) => (
                    <MembershipRow
                      key={`${request.group_id}-${request.student_id}`}
                      request={request}
                      onDecision={(status) =>
                        void runAction(
                          () => call(`/groups/${request.group_id}/decision`, 'POST', {
                            student_id: request.student_id,
                            status,
                          }),
                          status === 'active' ? 'Ученик добавлен' : 'Заявка отклонена',
                        )
                      }
                    />
                  ))}
                </div>
              ) : page === 'groups' ? (
                <GroupList onTool={(group_id, tool) => { setForm({ group_id }); setModal(tool); }} groups={filteredGroups} loading={loading} searching={Boolean(query.trim())} onAddStudent={user?.role === 'student' ? undefined : (groupId, email) => void runAction(() => call(`/groups/${groupId}/add-student`, 'POST', { email }), 'Ученик добавлен')} />
              ) : (
                <div className="columns">
                  <div className="sessionlist">
                    {filteredSessions.length === 0 ? (
                      <div className="empty">
                        <CalendarDays />
                        <b>{loading ? 'Загружаем расписание…' : query.trim() ? 'Ничего не найдено' : archiveVisible ? 'Завершённых защит пока нет' : 'Пока нет защит'}</b>
                        {!loading && (!archiveVisible || query.trim()) && <span>{query.trim() ? 'Попробуйте изменить запрос.' : 'Создайте расписание или присоединитесь к группе.'}</span>}
                      </div>
                    ) : filteredSessions.map((session) => (
                      <SessionCard
                        key={session.id}
                        session={session}
                        onEdit={() => {
                          setForm({ ...scheduleFields(session), edit: session.id });
                          setModal('session');
                        }}
                        onCancel={() => {
                          setForm({ id: session.id, title: session.title, when: formatDate(session.starts_at) + ' ' + formatTime(session.starts_at) });
                          setModal('cancel');
                        }}
                        onProject={() => setProjectorId(session.id)}
                        group={groups.find((group) => group.id === session.group_id)}
                        role={user?.role ?? 'student'}
                        now={now}
                        formatDate={formatDate}
                        formatTime={formatTime}
                        userId={user?.id ?? ''}
                        onChange={(id, action, from) => void runAction(() => call(`/sessions/${id}/${action}`, 'POST', { from }),
                          { cancel: 'Запись отменена', move: 'Запись перенесена', wait: 'Вы в листе ожидания', leave: 'Вы вышли из листа ожидания' }[action])}
                        onBook={(slotId) =>
                          void runAction(() => call(`/sessions/${slotId}/book`, 'POST'), 'Вы записаны на защиту')
                        }
                        onAdvance={(sessionId, slotId, action, comment) =>
                          void runAction(
                            () => call(`/sessions/${sessionId}/advance`, 'POST', { slot_id: slotId, action, comment }),
                            'Результат сохранён',
                          )
                        }
                      />
                    ))}
                  </div>

                  <aside className="rightcol">
                    <WeekPanel sessions={sessions} now={now} />
                    <div className="panel quick">
                      <div className="eyebrow">БЫСТРЫЕ ДЕЙСТВИЯ</div>
                      <button onClick={() => {
                        if (user?.role === 'student') {
                          void openJoinDialog();
                        } else {
                          setForm({});
                          setModal('group');
                        }
                      }}>
                        <span className="quickicon orangeicon"><Plus size={17} /></span>
                        <span>
                          <b>{user?.role === 'student' ? 'Найти группу' : 'Новая группа'}</b>
                          <small>{user?.role === 'student' ? 'Подать заявку на вступление' : 'Организовать предмет'}</small>
                        </span>
                        <ArrowRight size={15} />
                      </button>
                      <button onClick={() => setPage('schedule')}>
                        <span className="quickicon blueicon"><CalendarDays size={17} /></span>
                        <span><b>Моё расписание</b><small>Посмотреть все защиты</small></span>
                        <ArrowRight size={15} />
                      </button>
                      {(user?.role === 'teacher' || user?.role === 'admin') && (
                        <button onClick={() => setModal('requests')}>
                          <span className="quickicon"><Users size={17} /></span>
                          <span><b>Заявки учеников</b><small>{pendingRequests.length} ожидают решения</small></span>
                          <ArrowRight size={15} />
                        </button>
                      )}
                    </div>
                  </aside>
                </div>
              )}
            </>
          )}

          <footer>
            {page === 'overview' && <SocialLinks/>}
            © 2026 QueueLab <span>·</span> Сделано для комфортной учёбы
            <span className="smallright">Все времена: Москва (UTC+3)</span>
          </footer>
        </div>
      </main>

      {modal && modal !== 'register' && (
        <AppModal
          modal={modal}
          form={form}
          groups={groups}
          subjects={subjects}
          teachers={user?.role === 'admin' ? users.filter((account) => account.role !== 'student') : []}
          discoverableGroups={discoverableGroups}
          sessions={sessions}
          replaceForm={setForm}
          memberships={modal === 'roster' || modal === 'grades' ? memberships : pendingRequests}
          updateForm={updateForm}
          close={() => setModal('')}
          runAction={runAction}
          call={call}
          formatGroup={(group) => `${group.subject} · ${group.name}`}
        />
      )}

      {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Закрыть"><X size={15} /></button></div>}
    </div>
  );
}

function roleLabel(role?: Role) {
  if (role === 'admin') return 'Администратор';
  if (role === 'teacher') return 'Преподаватель';
  return 'Студент';
}

function Stat({ label, value, detail, icon, highlight = false }: {
  label: string;
  value: number;
  detail: string;
  icon: ReactNode;
  highlight?: boolean;
}) {
  return (
    <div className={`stat ${highlight ? 'highlight' : ''}`}>
      <div className="statlabel"><span>{label}</span>{icon}</div>
      <b>{value.toString().padStart(2, '0')}</b>
      <small>{detail}</small>
    </div>
  );
}

function Notice({ message, onClose }: { message: string; onClose: () => void }) {
  return <div className="notice">{message}<button onClick={onClose} aria-label="Закрыть"><X size={14} /></button></div>;
}

function GroupList({ groups, loading, searching, onAddStudent, onTool }: { onTool: (id: string, tool: 'invite' | 'grades') => void; groups: Group[]; loading: boolean; searching: boolean; onAddStudent?: (groupId: string, email: string) => void }) {
  if (loading && groups.length === 0) return <div className="panel"><p className="muted">Загружаем группы…</p></div>;
  if (groups.length === 0) return <div className="panel empty"><BookOpen /><b>{searching ? 'Ничего не найдено' : 'Групп пока нет'}</b><span>{searching ? 'Попробуйте изменить запрос.' : 'Создайте группу или подайте заявку на вступление.'}</span></div>;
  return (
    <div className="panel grouplist">
      {groups.map((group) => (
        <div className="userrow" key={group.id}>
          <div className="avatar bluebg"><BookOpen size={16} /></div>
          <span>{group.name}<small>{group.subject} · {group.teacher}</small></span>
          {onAddStudent && <div className="group-actions">
            <button className="secondary" onClick={() => onTool(group.id, 'grades')}>Ведомость</button>
            <button className="secondary" onClick={() => onTool(group.id, 'invite')}>QR-код</button>
          </div>}
          {onAddStudent && (
            <form onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              onAddStudent(group.id, String(data.get('email')));
            }}>
              <input name="email" type="email" required placeholder="Email ученика" aria-label="Email ученика" />
              <button className="secondary" type="submit">Добавить</button>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}

function MembershipRow({ request, onDecision }: {
  request: Membership;
  onDecision: (status: 'active' | 'rejected') => void;
}) {
  return (
    <div className="requestrow">
      <span>{request.name}<small>{request.email} · {request.group_name}</small></span>
      <button className="secondary" onClick={() => onDecision('active')}><Check size={15} />Принять</button>
      <button className="secondary" onClick={() => onDecision('rejected')}>Отклонить</button>
    </div>
  );
}

function AdminPanel({ users, subjects, onRoleChange, onAddSubject }: {
  users: AdminUser[];
  subjects: Subject[];
  onRoleChange: (userId: string, role: Role) => void;
  onAddSubject: () => void;
}) {
  return (
    <div className="panel">
      <h3>Пользователи</h3>
      {users.map((account) => (
        <div className="userrow" key={account.id}>
          <div className="avatar">{account.name[0]}</div>
          <span>{account.name}<small>{account.email}</small></span>
          <select value={account.role} onChange={(event) => onRoleChange(account.id, event.target.value as Role)}>
            <option value="student">Ученик</option>
            <option value="teacher">Преподаватель</option>
            <option value="admin">Администратор</option>
          </select>
        </div>
      ))}
      <h3>Предметы</h3>
      <div className="subject-list">
        {subjects.map((subject) => <span className="subject-item" key={subject.id}>{subject.name}</span>)}
        <button className="secondary subject-add" onClick={onAddSubject}><Plus size={15} />Добавить предмет</button>
      </div>
    </div>
  );
}

function SessionCard({ session, group, role, onEdit, onCancel, onProject, now, formatDate, formatTime, onBook, onAdvance, userId, onChange }: {
  onEdit: () => void;
  onCancel: () => void;
  onProject: () => void;
  session: Session;
  group?: Group;
  role: Role;
  now: number;
  formatDate: (value: string) => string;
  formatTime: (value: string) => string;
  userId: string;
  onChange: (id: string, action: 'cancel' | 'move' | 'wait' | 'leave', from?: string) => void;
  onBook: (slotId: string) => void;
  onAdvance: (sessionId: string, slotId: string, action: 'passed' | 'skipped' | 'revision', comment?: string) => void;
}) {
  const [revisionSlot, setRevisionSlot] = useState('');
  const [comment, setComment] = useState('');
  const mine = session.slots.find(slot => slot.student_id === userId && slot.status === 'booked');
  const passed = session.slots.some(slot => slot.student_id === userId && slot.status === 'passed');
  const availableCount = session.slots.filter((slot) => slot.status === 'available' && !slot.reserved && Date.parse(slot.starts_at) > now).length;
  const nextBooked = session.slots.find((slot) => slot.status === 'booked');
  const streams = Boolean(session.stream_capacity);
  const intervals = new Map<string, Slot[]>();
  if (streams) {
    for (const slot of session.slots) {
      if (!intervals.has(slot.starts_at)) intervals.set(slot.starts_at, []);
      intervals.get(slot.starts_at)!.push(slot);
    }
  }
  const renderSlot = (slot: Slot) => {
    const expired = slot.status === 'available' && Date.parse(slot.starts_at) < now;
    const canAdvance = Date.parse(session.ends_at) > now && role !== 'student' && slot.status === 'booked' && (streams || slot === nextBooked) && Date.parse(slot.starts_at) <= now;
    return (
      <Fragment key={slot.slot_id}>
        <div className={`slot ${expired ? 'expired' : slot.status}`}>
          <span>{streams ? `№${slot.position + 1}` : formatTime(slot.starts_at)}{!streams && (slot.status === 'available' || slot.status === 'booked') && ` – ${formatTime(slot.ends_at)}`}</span>
          <small>
            {slot.status === 'booked'
              ? slot.student || 'Занято'
              : slot.status === 'available'
                ? expired ? 'Время прошло' : slot.offered ? 'Предложено вам' : slot.reserved ? 'Предложено из листа ожидания' : 'Свободно'
                : slot.status === 'passed'
                  ? (streams ? `Сдано · ${slot.student}` : 'Сдано')
                  : slot.status === 'closed' ? 'Завершено' : slot.status === 'revision' ? `На доработку · ${slot.student}${slot.feedback ? ' — ' + slot.feedback : ''}` : streams ? `Пропуск · ${slot.student}` : 'Пропуск'}
          </small>
          {role === 'student' && !passed && slot.status === 'available' && !expired && (!slot.reserved || slot.offered) &&
            (!mine || Date.parse(mine.starts_at) > now) && (
            <button onClick={() => mine ? onChange(slot.slot_id, 'move', mine.slot_id) : onBook(slot.slot_id)}>
              {mine ? 'Перенести сюда' : slot.offered ? 'Принять предложение' : 'Записаться'}
            </button>
          )}
          {role === 'student' && mine === slot && Date.parse(slot.starts_at) > now &&
            <button onClick={() => onChange(slot.slot_id, 'cancel')}>Отменить запись</button>}
          {canAdvance && (
            <>
              <button className="tiny" onClick={() => onAdvance(session.id, slot.slot_id, 'passed')}>Сдал</button>
              <button className="tiny" onClick={() => { setRevisionSlot(slot.slot_id); setComment(''); }}>На доработку</button>
              <button className="tiny mutedbtn" onClick={() => onAdvance(session.id, slot.slot_id, 'skipped')}>Пропуск</button>
            </>
          )}
        </div>
        {canAdvance && revisionSlot === slot.slot_id && (
          <form className="modalform" onSubmit={event => {
            event.preventDefault();
            onAdvance(session.id, revisionSlot, 'revision', comment.trim());
            setRevisionSlot('');
          }}>
            <label>Что исправить<input required maxLength={500} value={comment} onChange={event => setComment(event.target.value)} /></label>
            <button className="secondary" disabled={!comment.trim()}>Сохранить результат</button>
            <button type="button" className="linkbtn" onClick={() => setRevisionSlot('')}>Отмена</button>
          </form>
        )}
      </Fragment>
    );
  };

  return (
    <article className="session">
      <div className="datebox">
        <b>{new Date(session.starts_at).toLocaleDateString('ru-RU', { day: '2-digit', timeZone: 'Europe/Moscow' })}</b>
        <small>{new Date(session.starts_at).toLocaleDateString('ru-RU', { month: 'short', timeZone: 'Europe/Moscow' }).replace('.', '').toUpperCase()}</small>
      </div>
      <div className="sessionbody">
        <div className="sessionmeta">
          <span className="tag blue">{group?.subject ?? 'Лабораторная'}</span>
          {streams && <span className="tag">По потокам · до {session.stream_capacity} чел.</span>}
          <span className="muted">{formatDate(session.starts_at)}</span>
        </div>
        <h3>{session.title}</h3>
        <div className="sessionfoot">
          <span><Clock3 size={14} />{formatTime(session.starts_at)} — {formatTime(session.ends_at)} · UTC+3</span>
          <span><Users size={14} />Свободно: {availableCount}</span>
          {role !== 'student' && Date.parse(session.starts_at) > now && <>
            <button className="secondary" onClick={onEdit}>Изменить</button>
            <button className="secondary" onClick={onCancel}>Отменить защиту</button>
          </>}
          {role !== 'student' && Date.parse(session.ends_at) > now &&
            <button className="secondary" onClick={onProject}>Режим проектора</button>}
          {role === 'student' && mine && <span>Ваша запись №{mine.position + 1}</span>}
        </div>
        <div className="slots">
          {!streams ? session.slots.map(renderSlot) : Array.from(intervals, ([start, seats]) => {
            const open = Date.parse(start) > now;
            const free = seats.filter(seat => seat.status === 'available' && !seat.reserved);
            const offered = seats.find(seat => seat.offered);
            const target = offered ?? free[0];
            const roster = seats.filter(seat => seat.status !== 'available' && (role !== 'student' || seat.student_id === userId));
            const canBook = role === 'student' && open && target && !passed &&
              (!mine || (mine.starts_at !== start && Date.parse(mine.starts_at) > now));
            return (
              <section className="stream" key={start}>
                <div className="stream-head">
                  <b>{formatTime(start)} – {formatTime(seats[0].ends_at)}</b>
                  <small>{!open ? (Date.parse(seats[0].ends_at) > now ? 'Идёт поток' : 'Завершён') :
                    offered ? 'Предложено вам' : mine?.starts_at === start ? 'Ваш поток' :
                    `Свободно: ${free.length} из ${seats.length}`}</small>
                  {canBook && <button className="secondary" onClick={() => mine ? onChange(target.slot_id, 'move', mine.slot_id) : onBook(target.slot_id)}>
                    {mine ? 'Перенести сюда' : offered ? 'Принять предложение' : 'Записаться'}
                  </button>}
                </div>
                {roster.map(renderSlot)}
              </section>
            );
          })}
          {role === 'student' && !mine && !passed && Date.parse(session.ends_at) > now && (session.waiting || (availableCount === 0 && (!streams || session.slots.some(slot => Date.parse(slot.starts_at) > now)))) && (
            <button className="secondary" onClick={() => onChange(session.id, session.waiting ? 'leave' : 'wait')}>
              {session.waiting ? 'Выйти из листа ожидания' : 'Встать в лист ожидания'}
            </button>
          )}
        </div>
      </div>
      <div className="sessionstatus">{Date.parse(session.ends_at) <= now ? 'Завершена' : 'В расписании'}</div>
    </article>
  );
}

function WeekPanel({ sessions, now }: { sessions: Session[]; now: number }) {
  const dayMs = 24 * 60 * 60 * 1000;
  const moscowOffset = 3 * 60 * 60 * 1000;
  const today = new Date(now + moscowOffset);
  const dayIndex = (today.getUTCDay() + 6) % 7;
  const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - dayIndex);
  const daysWithSessions = new Set<number>();
  let sessionCount = 0;
  for (const session of sessions) {
    const index = Math.floor((Date.parse(session.starts_at) + moscowOffset - monday) / dayMs);
    if (index >= 0 && index < 7) {
      daysWithSessions.add(index);
      sessionCount++;
    }
  }
  return (
    <div className="panel weekpanel">
      <div className="panelhead">
        <div><span className="eyebrow">ВАШ ПРОГРЕСС</span><h3>Эта неделя</h3></div>
        <Activity size={18} />
      </div>
      <div className="weekdays">
        {['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'].map((day, index) => (
          <div className={index === dayIndex ? 'today' : ''} key={day}>
            <span>{day}</span><b>{new Date(monday + dayMs * index).getUTCDate()}</b>{daysWithSessions.has(index) && <i aria-label="Есть защита" />}
          </div>
        ))}
      </div>
      <div className="divider" />
      <div className="legend"><i className="dot blueDot" />Защита<span className="smallright">Защит на неделе: {sessionCount}</span></div>
    </div>
  );
}

function AppModal({ modal, sessions, replaceForm, form, groups, subjects, teachers, discoverableGroups, memberships, updateForm, close, runAction, call, formatGroup }: {
  sessions: Session[];
  replaceForm: (values: Record<string,string>) => void;
  modal: Exclude<Modal, '' | 'register'>;
  form: Record<string, string>;
  groups: Group[];
  subjects: Subject[];
  teachers: AdminUser[];
  discoverableGroups: DiscoverableGroup[];
  memberships: Membership[];
  updateForm: (key: string, value: string) => void;
  close: () => void;
  runAction: (action: () => Promise<unknown>, successMessage?: string) => Promise<void>;
  call: (path: string, method?: string, data?: unknown) => Promise<any>;
  formatGroup: (group: Group) => string;
}) {
  const titles: Record<Exclude<Modal, '' | 'register'>, string> = {
    group: 'Новая учебная группа',
    session: form.edit ? 'Изменить защиту' : 'Создать защиту',
    cancel: 'Отменить защиту?',
    grades: 'Ведомость группы',
    invite: 'Приглашение по QR-коду',
    join: 'Вступить в группу',
    subject: 'Новый предмет',
    requests: 'Заявки на вступление',
    roster: 'Состав групп',
  };

  const [templates, setTemplates] = useState<ScheduleTemplate[]>([]);
  const [templateError, setTemplateError] = useState('');
  const [saving, setSaving] = useState(false);
  const editing = sessions.find(s => s.id === form.edit);
  const locked = editing?.slots.some(s => s.status !== 'available');
  const repeat = form.frequency ? Number(form.repeat || 2) : 1;
  useEffect(() => {
    if (modal !== 'session' || form.edit) return;
    let active = true;
    call('/sessions/templates').then(result => {
      if (active) setTemplates(result.templates ?? []);
    }).catch(() => { if (active) setTemplateError('Шаблоны недоступны. Заполните форму вручную.'); });
    return () => { active = false; };
  }, [modal, form.edit]);

  const selected = groups.find(g => g.id === form.group_id);
  const streams = form.mode === 'streams';
  const capacity = Number(form.capacity ?? 5);
  const interval = Number(form.slot_minutes ?? 20);
  const end = form.starts_at && form.end_time ? form.starts_at.slice(0, 10) + 'T' + form.end_time : '';
  const count = (Date.parse(end + '+03:00') - Date.parse(form.starts_at + '+03:00')) / 60000 / interval;
  const issue = !end ? 'Укажите начало и окончание в один день.' :
    count <= 0 ? 'Окончание должно быть позже начала.' :
    !Number.isInteger(interval) || interval < 1 || !Number.isInteger(count) ? 'Разделите время на полные интервалы без остатка.' :
    !Number.isInteger(capacity) || capacity < 1 || capacity > 100 ? 'В потоке может быть от 1 до 100 человек.' :
    count * capacity > 1000 ? 'На одну защиту можно создать до 1000 мест.' : '';

  const overLimit = streams && !issue && count * capacity * repeat > 5000;
  const submitSession = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const startsAt = form.starts_at ? new Date(`${form.starts_at}+03:00`).toISOString() : '';
    void runAction(
      () => call(form.edit ? '/sessions/' + form.edit + '/edit' : '/sessions', 'POST', {
        ...(!form.edit ? { repeat, weeks: Number(form.frequency || 1), template: form.template?.trim() } : {}),
        group_id: form.group_id,
        title: form.title,
        ...(streams ? { stream_capacity: capacity, ends_at: new Date(end + '+03:00').toISOString() } : {}),
        starts_at: startsAt,
        slot_minutes: Number(form.slot_minutes || 20),
      }),
      form.edit ? 'Защита изменена' : repeat > 1 ? 'Создано занятий: ' + repeat : 'Расписание создано',
    ).finally(() => setSaving(false));
  };

  return (
    <div className="modalshade" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className={modal === 'grades' ? 'modal grade-modal' : 'modal'}>
        <div className="modalhead">
          <div><div className="eyebrow">QUEUE LAB</div><h2>{titles[modal]}</h2></div>
          <button className="iconbtn" onClick={close} aria-label="Закрыть"><X size={18} /></button>
        </div>

        {modal === 'invite' && selected && <Invite group={selected}/>}
        {modal === 'grades' && selected && <Gradebook group={selected} members={memberships} sessions={sessions}/>}
        {modal === 'cancel' && <div className="modalform">
          <strong>{form.title} · {form.when}</strong>
          <p>Отменится только это занятие. Записи и лист ожидания будут удалены. Участники получат уведомления.</p>
          <button className="primary" onClick={() => runAction(() => call('/sessions/' + form.id + '/cancel-session', 'POST'), 'Защита отменена')}>Да, отменить защиту</button>
          <button className="secondary" onClick={close}>Оставить защиту</button>
        </div>}
        {modal === 'group' && (
          <form onSubmit={(event) => {
            event.preventDefault();
            void runAction(() => call('/groups', 'POST', form), 'Группа создана');
          }} className="modalform">
            <label>Название группы
              <input required minLength={2} placeholder="ИС-21 · Практика" value={form.name ?? ''} onChange={(event) => updateForm('name', event.target.value)} />
            </label>
            {teachers.length > 0 && <label>Преподаватель
              <select required value={form.teacher_id ?? ''} onChange={(event) => updateForm('teacher_id', event.target.value)}>
                <option value="">Выберите преподавателя</option>
                {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
              </select>
            </label>}
            <label>Предмет
              <select required value={form.subject_id ?? ''} onChange={(event) => updateForm('subject_id', event.target.value)}>
                <option value="">Выберите предмет</option>
                {subjects.map((subject) => <option value={subject.id} key={subject.id}>{subject.name}</option>)}
              </select>
            </label>
            {subjects.length === 0 && <p className="hint">Сначала добавьте предмет в панели администратора.</p>}
            <button className="primary full" disabled={subjects.length === 0}>Создать группу <ArrowRight size={16} /></button>
          </form>
        )}

        {modal === 'session' && (
          <form onSubmit={submitSession} className="modalform schedule-form">
            {form.edit && <div className="hint">Меняется только это занятие. {locked && 'Записи сохранятся. Для переноса измените время начала.'}</div>}
            {!form.edit && templates.length > 0 && <div className="template-picker">
              <label>Шаблон
                <select aria-label="Шаблон" value={form.template_id ?? ''} onChange={event => {
                  const item = templates.find(t => t.id === event.target.value);
                  if (!item) return replaceForm({ slot_minutes: '20' });
                  const values = scheduleFields(item.settings);
                  const first = new Date(item.settings.starts_at);
                  const step = (item.settings.weeks || 1) * 7 * 86400000;
                  const periods = Math.max(1, Math.floor((Date.now() - first.getTime()) / step) + 1);
                  values.starts_at = moscowInput(new Date(first.getTime() + periods * step).toISOString());
                  replaceForm({ ...values, template_id: item.id });
                }}>
                  <option value="">Без шаблона</option>
                  {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              {form.template_id && <button type="button" className="linkbtn" onClick={async () => {
                if (!window.confirm('Удалить шаблон? Созданные защиты сохранятся.')) return;
                try {
                  await call('/sessions/templates','POST',{id:form.template_id});
                  setTemplates(list => list.filter(t => t.id !== form.template_id));
                  updateForm('template_id', '');
                } catch { setTemplateError('Не удалось удалить шаблон.'); }
              }}>Удалить шаблон</button>}
            </div>}
            {templateError && <small role="alert">{templateError}</small>}
            <label>Группа
              <select disabled={!!form.edit} required value={form.group_id ?? ''} onChange={(event) => updateForm('group_id', event.target.value)}>
                <option value="">Выберите группу</option>
                {groups.map((group) => <option value={group.id} key={group.id}>{group.name} · {group.subject}</option>)}
              </select>
            </label>
            <label>Название защиты
              <input required minLength={2} placeholder="Лабораторная № 3" value={form.title ?? ''} onChange={(event) => updateForm('title', event.target.value)} />
            </label>
            <label>Тип защиты
              <select disabled={locked} value={form.mode ?? 'standard'} onChange={event => updateForm('mode', event.target.value)}>
                <option value="standard">Стандартная очередь</option>
                <option value="streams">По потокам</option>
              </select>
            </label>
            <label>{streams ? 'Начало (Москва)' : 'Начало пары (Москва)'}
              <input required type="datetime-local" value={form.starts_at ?? ''} onChange={event => {
                const value = event.target.value;
                if (locked && editing && streams && value) {
                  const endAt = Date.parse(value + '+03:00') + Date.parse(editing.ends_at) - Date.parse(editing.starts_at);
                  updateForm('end_time', moscowInput(new Date(endAt).toISOString()).slice(11));
                }
                updateForm('starts_at', value);
              }} />
            </label>
            {streams && <label>Окончание (Москва)
              <input required disabled={locked} type="time" value={form.end_time ?? ''} onChange={event => updateForm('end_time', event.target.value)} />
            </label>}
            <div className={streams ? 'stream-fields' : ''}>
              <label>{streams ? 'Интервал, мин' : 'Длительность слота, мин'}
                <input required disabled={locked} type="number" min={streams ? 1 : 5} max={streams ? 1440 : 60} value={form.slot_minutes ?? '20'} onChange={event => updateForm('slot_minutes', event.target.value)} />
              </label>
              {streams && <label>Человек в потоке
                <input required disabled={locked} type="number" min="1" max="100" value={form.capacity ?? '5'} onChange={event => updateForm('capacity', event.target.value)} />
              </label>}
            </div>
            <div className="hint" aria-live="polite">{streams ? issue || `Потоков: ${count} · Мест всего: ${count * capacity}. Каждый выбирает одно время.` : 'Пара длится 1 час 20 минут. Слоты создаются автоматически.'}</div>
            {!form.edit && <>
              <div className="stream-fields">
                <label>Повторять
                  <select value={form.frequency ?? ''} onChange={e => {
                    updateForm('frequency', e.target.value);
                    if (Number(form.repeat || 1) < 2) updateForm('repeat', '2');
                  }}>
                    <option value="">Один раз</option>
                    <option value="1">Каждую неделю</option>
                    <option value="2">Раз в две недели</option>
                  </select>
                </label>
                {form.frequency && <label>Всего занятий
                  <input type="number" min="2" max="26" required value={form.repeat ?? '2'} onChange={e => updateForm('repeat', e.target.value)}/>
                </label>}
              </div>
              {form.frequency && form.starts_at && repeat >= 2 && repeat <= 26 && <small className="muted">
                Последнее занятие: {new Date(Date.parse(form.starts_at + '+03:00') + (repeat - 1) * Number(form.frequency) * 604800000).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})}
              </small>}
              <label>Сохранить как шаблон
                <input maxLength={80} placeholder="Необязательно · название шаблона" value={form.template ?? ''} onChange={e => updateForm('template', e.target.value)}/>
              </label>
            </>}
            {overLimit && <small role="alert">В серии может быть до 5000 мест. Уменьшите число занятий или мест.</small>}
            <button disabled={saving || overLimit || (streams && !!issue)} className="primary full">
              {form.edit ? 'Сохранить изменения' : 'Создать расписание'} <ArrowRight size={16} />
            </button>
          </form>
        )}

        {modal === 'join' && (
          <div className="modalform">
            {discoverableGroups.map((group) => (
              <button key={group.id} className="joinrow" disabled={group.status !== 'available' && group.status !== 'rejected'} onClick={() =>
                void runAction(() => call(`/groups/${group.id}/join`, 'POST'), 'Заявка отправлена преподавателю')
              }>
                <span>{formatGroup(group)}</span><small>{joinLabels[group.status]}</small>
              </button>
            ))}
            {discoverableGroups.length === 0 && <p className="muted">Сейчас нет доступных групп для вступления.</p>}
          </div>
        )}

        {modal === 'subject' && (
          <form className="modalform" onSubmit={(event) => {
            event.preventDefault();
            void runAction(() => call('/admin/subjects', 'POST', form), 'Предмет добавлен');
          }}>
            <label>Название предмета
              <input required minLength={2} placeholder="Название дисциплины" value={form.name ?? ''} onChange={(event) => updateForm('name', event.target.value)} />
            </label>
            <button className="primary full">Добавить предмет</button>
          </form>
        )}

        {modal === 'roster' && (
          <div className="roster">
            {groups.length === 0 && <p className="muted">Групп пока нет.</p>}
            {groups.map(group => {
              const students = memberships
                .filter(member => member.group_id === group.id && member.status === 'active')
                .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
              return (
                <details key={group.id}>
                  <summary><strong>{group.name}</strong> · {group.subject} ({students.length})</summary>
                  <p className="muted">Преподаватель · {group.teacher}</p>
                  {students.length > 0
                    ? <ul>{students.map(student => <li key={student.student_id}>{student.name}</li>)}</ul>
                    : <p className="muted">В группе пока нет учеников.</p>}
                </details>
              );
            })}
          </div>
        )}
        {modal === 'requests' && (
          <div className="modalform">
            {memberships.map((request) => (
              <MembershipRow
                key={`${request.group_id}-${request.student_id}`}
                request={request}
                onDecision={(status) => void runAction(
                  () => call(`/groups/${request.group_id}/decision`, 'POST', { student_id: request.student_id, status }),
                  status === 'active' ? 'Ученик добавлен' : 'Заявка отклонена',
                )}
              />
            ))}
            {memberships.length === 0 && <p className="muted">Новых заявок пока нет.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
