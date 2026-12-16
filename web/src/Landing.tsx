import { useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, Clock3, BookOpen, Play, RotateCcw, Send, Users } from 'lucide-react';
import './landing.css';

const situations = [
  ['Защита затянулась', 'Староста уточняет, кто сейчас сдаёт, и пересчитывает время для остальных.', 'Преподаватель отмечает результат. Очередь учитывает длительность защиты и обновляет время следующих записей.'],
  ['Все места заняты', 'Студенты следят за сообщениями об отменах и договариваются, кто займёт место.', 'Студент встаёт в лист ожидания. Когда место освобождается, сервис предлагает его участнику из списка.'],
  ['Работу нужно исправить', 'Замечания остаются в переписке или в конспекте студента.', 'Преподаватель выбирает «На доработку» и пишет комментарий. Студент видит замечания и может записаться снова.'],
];

const questions = [
  ['Как попасть в свою группу?', 'Создайте аккаунт, откройте раздел «Группы» и подайте заявку преподавателю. После подтверждения выберите защиту и свободное время в расписании.'],
  ['Как организовать защиту преподавателю?', 'Зарегистрируйтесь и попросите администратора вашего QueueLab назначить роль преподавателя и добавить предмет. Создайте группу, примите заявки студентов и откройте запись на защиту.'],
  ['Нужен ли Telegram?', 'Очередь и уведомления доступны на сайте. Чтобы получать сообщения в Telegram, откройте настройки, перейдите по личной ссылке к боту и нажмите Start.'],
  ['Можно ли поменять время?', 'Да. Откройте расписание и перенесите запись на свободное время. Если планы изменились, отмените запись, чтобы место досталось другому студенту.'],
];

const example = [
  { time: '14:30', ahead: 'Перед вами 2 человека', message: 'Вы записаны на 14:30', action: 'Завершить первую защиту' },
  { time: '14:35', ahead: 'Перед вами 1 человек', message: 'Время изменилось на 14:35', action: 'Пропустить отсутствующего' },
  { time: '14:25', ahead: 'Ваша очередь', message: 'Можно заходить на защиту', action: 'Повторить демо' },
];

function QueueExample() {
  const [step, setStep] = useState(0);
  const current = example[step];
  return (
    <section className="sample panel" id="demo" aria-label="Демо очереди">
      <div className="demo-heading">
        <span className="eyebrow">ДЕМО · РАСПИСАНИЕ ЗАЩИТ</span>
        <span className="sessionstatus"><i className="live"/>Идёт приём</span>
      </div>
      <div className="demo-title">
        <div className="datebox"><b>16</b><small>ДЕК</small></div>
        <div className="sessionbody">
          <span className="tag blue">Алгоритмы и структуры данных</span>
          <h2>Лабораторная работа № 4</h2>
        </div>
      </div>
      <div aria-live="polite">
        <div className="stat highlight example-time">
          <div><div className="eyebrow">ВАША ЗАПИСЬ</div><strong>{current.time}</strong></div>
          <b>{current.ahead}</b>
        </div>
        <div className="slots">
          {['Анна К.', 'Михаил С.', 'Вы'].map((name, index) => (
            <div key={name} className="slot booked">
              <span>{['14:10', step ? '14:25' : '14:20', current.time][index]}</span>
              <small>{name}</small>
              <b className={index === step ? 'tag blue' : 'muted'}>
                {index < step ? (index === 0 ? 'Сдано' : 'Пропуск') :
                  index === step ? (step === 0 ? 'На защите' : 'Вызван') : 'В очереди'}
              </b>
            </div>
          ))}
        </div>
        <div className="ping"><Send size={16}/> {current.message}</div>
      </div>
      <div className="demo-actions">
        <span className="muted">{['Попробуйте роль преподавателя', 'Первая защита заняла 15 минут', 'Второй студент не пришёл'][step]}</span>
        <button className="secondary" onClick={() => setStep((step + 1) % example.length)}>
          {step === 2 ? <RotateCcw size={15}/> : <Play size={14}/>}
          {current.action}
        </button>
      </div>
    </section>
  );
}

function Brand() {
  return <a className="ql-brand" href="#top">queue<span className="orange">lab</span></a>;
}

type LandingProps = {
  signedIn: boolean;
  onStart: (register: boolean) => void;
  themeButton: ReactNode;
};

export function SocialLinks() {
  return (
    <div className="social-links">
      <strong>Наши социальные сети:</strong>
      <a href="https://t.me/queuelab_hse" target="_blank" rel="noopener noreferrer">
        <Send size={24} aria-hidden="true" />
        Телеграм-канал QueueLab
      </a>
    </div>
  );
}

export default function Landing({ signedIn, onStart, themeButton }: LandingProps) {
  const [scenario, setScenario] = useState(0);
  const actionLabel = signedIn ? 'Вернуться в кабинет' : 'Создать аккаунт';
  return (
    <div className="landing" id="top">
      <header className="ql-wrap">
        <Brand />
        <nav>
          <a href="#features">Как работает</a>
          <a href="#compare">Сравнение</a>
          <a href="#faq">Вопросы</a>
        </nav>
        <div className="access">{themeButton}<button className="secondary" onClick={() => onStart(false)}>{signedIn ? 'В кабинет' : 'Войти'} <ArrowRight size={16}/></button></div>
      </header>
      <main>
        <div className="ql-wrap intro">
          <div className="pitch">
            <div className="eyebrow">ЭЛЕКТРОННАЯ ОЧЕРЕДЬ ДЛЯ ВУЗОВ</div>
            <h1>Защита лабораторных<br/>без толпы у двери<span className="orange">.</span></h1>
            <p>Выберите время защиты и следите за очередью с телефона. Подключите Telegram, чтобы узнать, когда перед вами останется один человек.</p>
            <div className="actions">
              <button className="primary" onClick={() => onStart(!signedIn)}>{actionLabel} <ArrowRight size={19}/></button>
              <a className="secondary" href="#demo">
                <Play size={16}/> Попробовать демо
              </a>
            </div>
          </div>
          <QueueExample />
        </div>
        <section className="benefits" id="features">
          <div className="ql-wrap">
            <h2>От записи до результата</h2>
            <div className="features">
              <article className="stat"><Clock3/><h3>Выберите время</h3><p>Вступите в группу и займите свободное место в расписании. Если всё занято, встаньте в лист ожидания.</p></article>
              <article className="stat"><Users/><h3>Следите за очередью</h3><p>На телефоне видно, сколько человек впереди. Преподаватель может вывести номера записей на проектор.</p></article>
              <article className="stat"><BookOpen/><h3>Получите результат</h3><p>Преподаватель отмечает сдачу или оставляет комментарий. Замечания можно открыть перед повторной защитой.</p></article>
            </div>
          </div>
        </section>
        <section className="ql-wrap comparison" id="compare">
          <h2>Что делать, если план изменился?</h2>
          <div className="choices">
            {situations.map(([label], i) => <button className="secondary" key={label} aria-pressed={i === scenario} onClick={() => setScenario(i)}>{label}</button>)}
          </div>
          <div className="sides" aria-live="polite">
            <article className="stat"><h3>Чат группы</h3><p>{situations[scenario][1]}</p></article>
            <article className="stat highlight"><h3>QueueLab</h3><p>{situations[scenario][2]}</p></article>
          </div>
          <details className="alternatives">
            <summary>Чем QueueLab отличается от календаря и ботов?<ChevronDown size={20}/></summary>
            <p><a href="https://support.google.com/calendar/answer/10729749?hl=ru">Google Календарь</a> удобен для бронирования свободного времени. В QueueLab после записи начинается живая очередь. Если защита продлилась дольше, следующие студенты увидят новое время.</p>
            <p><a href="https://github.com/alllexey-dev/ITMO.Queue">ITMO.Queue</a> позволяет записываться через Telegram и следить за очередью в браузере. В QueueLab весь приём можно провести на сайте, включая запись, отметку результата преподавателем и комментарий к доработке. Telegram подключается по желанию.</p>
          </details>
        </section>
        <section className="ql-wrap faq" id="faq">
          <h2>Частые вопросы</h2>
          <div>{questions.map(([title, body]) => (
            <details key={title}><summary>{title}<ChevronDown size={20}/></summary><p>{body}</p></details>
          ))}</div>
        </section>
      </main>
      <footer className="ql-wrap">
        <Brand/>
        <SocialLinks/>
        <button className="primary" onClick={() => onStart(!signedIn)}>{actionLabel} <ArrowRight size={18}/></button>
      </footer>
    </div>
  );
}
