import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { I18nText } from "@solidus-cad/sdk";
import { tx } from "../i18n.ts";
import { openExternal } from "../desktop.ts";
import { interestAvailable, interestCount, notifyByEmail, refreshCounts, vote, voted } from "./interest.ts";
import "./soon.css";

/**
 * Bubble of an announced feature (greyed "Coming soon" tab or tool): what it is, "I'm interested" with the number of
 * interested people, "Notify me by e-mail". Texts in the 15 languages of the interface, kept here.
 */

const T = {
  intro: {
    fr: "Pas encore disponible. Dites-nous si elle vous intéresse : les fonctions les plus demandées arrivent en premier.",
    en: "Not available yet. Tell us if you want it: the most requested features come first.",
    de: "Noch nicht verfügbar. Sagen Sie uns, ob Sie sie brauchen: Die meistgewünschten Funktionen kommen zuerst.",
    es: "Aún no disponible. Díganos si le interesa: las funciones más pedidas llegan primero.",
    it: "Non ancora disponibile. Diteci se vi interessa: le funzioni più richieste arrivano per prime.",
    pt: "Ainda não disponível. Diga-nos se lhe interessa: as funções mais pedidas chegam primeiro.",
    pl: "Jeszcze niedostępne. Daj nam znać, czy tego potrzebujesz: najczęściej zgłaszane funkcje pojawią się pierwsze.",
    ru: "Пока недоступно. Сообщите, нужна ли вам эта функция: самые востребованные появятся первыми.",
    cs: "Zatím není k dispozici. Dejte nám vědět, jestli o ni máte zájem: nejžádanější funkce přijdou první.",
    tr: "Henüz mevcut değil. İlgilendiğinizi bize bildirin: en çok istenen özellikler önce gelir.",
    zh: "尚未推出。告诉我们您是否需要：需求最多的功能将优先推出。",
    "zh-TW": "尚未推出。告訴我們您是否需要：需求最多的功能將優先推出。",
    ja: "まだ利用できません。必要かどうかお知らせください。要望の多い機能から先に提供します。",
    ko: "아직 제공되지 않습니다. 필요하시면 알려 주세요. 요청이 많은 기능부터 먼저 제공됩니다.",
    ar: "غير متاحة بعد. أخبرنا إن كانت تهمك: الميزات الأكثر طلبًا تأتي أولًا.",
  },
  interested: {
    fr: "Ça m'intéresse", en: "I'm interested", de: "Interessiert mich", es: "Me interesa", it: "Mi interessa", pt: "Tenho interesse",
    pl: "Jestem zainteresowany", ru: "Мне интересно", cs: "Mám zájem", tr: "İlgileniyorum", zh: "我感兴趣", "zh-TW": "我有興趣",
    ja: "興味あり", ko: "관심 있어요", ar: "أنا مهتم",
  },
  noted: {
    fr: "✓ Intérêt noté", en: "✓ Interest noted", de: "✓ Interesse vermerkt", es: "✓ Interés registrado", it: "✓ Interesse registrato",
    pt: "✓ Interesse registado", pl: "✓ Zainteresowanie zapisane", ru: "✓ Интерес учтён", cs: "✓ Zájem zaznamenán", tr: "✓ İlginiz kaydedildi",
    zh: "✓ 已记录", "zh-TW": "✓ 已記錄", ja: "✓ 受け付けました", ko: "✓ 관심 등록됨", ar: "✓ تم تسجيل اهتمامك",
  },
  count: {
    fr: "Intéressés : {n}", en: "Interested: {n}", de: "Interessiert: {n}", es: "Interesados: {n}", it: "Interessati: {n}", pt: "Interessados: {n}",
    pl: "Zainteresowani: {n}", ru: "Заинтересованы: {n}", cs: "Zájemci: {n}", tr: "İlgilenenler: {n}", zh: "感兴趣：{n}", "zh-TW": "有興趣：{n}",
    ja: "興味あり：{n}", ko: "관심: {n}", ar: "المهتمون: {n}",
  },
  anonymous: {
    fr: "Anonyme, un vote par installation.", en: "Anonymous, one vote per installation.", de: "Anonym, eine Stimme pro Installation.",
    es: "Anónimo, un voto por instalación.", it: "Anonimo, un voto per installazione.", pt: "Anónimo, um voto por instalação.",
    pl: "Anonimowo, jeden głos na instalację.", ru: "Анонимно, один голос на установку.", cs: "Anonymně, jeden hlas na instalaci.",
    tr: "Anonim, kurulum başına bir oy.", zh: "匿名，每个安装一票。", "zh-TW": "匿名，每個安裝一票。", ja: "匿名、1 インストールにつき 1 票。",
    ko: "익명, 설치당 한 표.", ar: "مجهول الهوية، صوت واحد لكل تثبيت.",
  },
  notify: {
    fr: "Être prévenu par e-mail", en: "Notify me by e-mail", de: "Per E-Mail benachrichtigen", es: "Avisarme por correo", it: "Avvisami via e-mail",
    pt: "Avisar-me por e-mail", pl: "Powiadom mnie e-mailem", ru: "Сообщить по e-mail", cs: "Upozornit e-mailem", tr: "E-postayla haber ver",
    zh: "通过邮件通知我", "zh-TW": "以電子郵件通知我", ja: "メールで知らせる", ko: "이메일로 알림 받기", ar: "أبلغني بالبريد الإلكتروني",
  },
  email: {
    fr: "Votre adresse e-mail", en: "Your e-mail address", de: "Ihre E-Mail-Adresse", es: "Su correo electrónico", it: "Il vostro indirizzo e-mail",
    pt: "O seu endereço de e-mail", pl: "Twój adres e-mail", ru: "Ваш адрес e-mail", cs: "Vaše e-mailová adresa", tr: "E-posta adresiniz",
    zh: "您的邮箱地址", "zh-TW": "您的電子郵件地址", ja: "メールアドレス", ko: "이메일 주소", ar: "عنوان بريدك الإلكتروني",
  },
  send: {
    fr: "Me prévenir", en: "Notify me", de: "Benachrichtigen", es: "Avisarme", it: "Avvisami", pt: "Avisar-me", pl: "Powiadom", ru: "Сообщить",
    cs: "Upozornit", tr: "Haber ver", zh: "通知我", "zh-TW": "通知我", ja: "知らせる", ko: "알림 받기", ar: "أبلغني",
  },
  sent: {
    fr: "C'est noté : un seul e-mail, quand elle sera disponible.", en: "Done: a single e-mail, when it is available.",
    de: "Notiert: eine einzige E-Mail, sobald sie verfügbar ist.", es: "Hecho: un único correo, cuando esté disponible.",
    it: "Fatto: un'unica e-mail, quando sarà disponibile.", pt: "Feito: um único e-mail, quando estiver disponível.",
    pl: "Gotowe: jeden e-mail, gdy będzie dostępna.", ru: "Готово: одно письмо, когда функция появится.", cs: "Hotovo: jediný e-mail, až bude k dispozici.",
    tr: "Tamam: kullanıma sunulduğunda tek bir e-posta.", zh: "已登记：上线时只发一封邮件。", "zh-TW": "已登記：推出時只寄一封郵件。",
    ja: "登録しました。提供開始時にメールを 1 通だけお送りします。", ko: "등록되었습니다. 제공될 때 이메일 한 통만 보내 드립니다.",
    ar: "تم: رسالة واحدة فقط عند توفرها.",
  },
  failed: {
    fr: "Envoi impossible, réessayez plus tard.", en: "Could not send, try again later.", de: "Senden nicht möglich, bitte später erneut versuchen.",
    es: "No se pudo enviar, inténtelo más tarde.", it: "Invio non riuscito, riprovate più tardi.", pt: "Não foi possível enviar, tente mais tarde.",
    pl: "Nie udało się wysłać, spróbuj później.", ru: "Не удалось отправить, повторите позже.", cs: "Odeslání se nezdařilo, zkuste to později.",
    tr: "Gönderilemedi, daha sonra tekrar deneyin.", zh: "发送失败，请稍后再试。", "zh-TW": "傳送失敗，請稍後再試。", ja: "送信できませんでした。後でもう一度お試しください。",
    ko: "보내지 못했습니다. 나중에 다시 시도해 주세요.", ar: "تعذر الإرسال، حاول لاحقًا.",
  },
  github: {
    fr: "Le demander sur GitHub", en: "Ask for it on GitHub", de: "Auf GitHub anfragen", es: "Pedirla en GitHub", it: "Chiederla su GitHub",
    pt: "Pedir no GitHub", pl: "Poproś na GitHubie", ru: "Запросить на GitHub", cs: "Požádat na GitHubu", tr: "GitHub'da iste",
    zh: "在 GitHub 上提出", "zh-TW": "在 GitHub 上提出", ja: "GitHub でリクエスト", ko: "GitHub에서 요청", ar: "اطلبها على GitHub",
  },
} satisfies Record<string, I18nText>;

const ISSUES_URL = "https://github.com/solidus-cad/solidus-core/issues";
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

/** "I'm interested" button, then "✓ Interest noted", with the number of interested people when known. */
export function InterestButton(props: { feature: string; compact?: boolean }) {
  onMount(() => void refreshCounts());
  const [failed, setFailed] = createSignal(false);
  const count = () => interestCount(props.feature);
  return (
    <span class="soon-interest" classList={{ compact: !!props.compact }}>
      <button
        type="button"
        class="soon-vote"
        classList={{ done: voted(props.feature) }}
        aria-pressed={voted(props.feature)}
        disabled={voted(props.feature)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setFailed(false);
          void vote(props.feature).then((ok) => setFailed(!ok));
        }}
      >
        {voted(props.feature) ? tx(T.noted) : tx(T.interested)}
      </button>
      <Show when={count() !== undefined && count()! > 0}>
        <small class="soon-count">{tx(T.count).replace("{n}", String(count()))}</small>
      </Show>
      <Show when={failed()}>
        <small class="soon-error">{tx(T.failed)}</small>
      </Show>
    </span>
  );
}

interface Opened {
  feature: string;
  label: string;
  x: number;
  y: number;
}
const [opened, setOpened] = createSignal<Opened | null>(null);

/** Opens (or closes, second click on the same element) the bubble of an announced feature under `anchor`. */
export function openSoonBubble(feature: string, label: string, anchor: Element, toggle = true): void {
  if (toggle && opened()?.feature === feature) {
    setOpened(null);
    return;
  }
  const r = anchor.getBoundingClientRect();
  const width = 300;
  setOpened({ feature, label, x: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), y: r.bottom + 6 });
}

/** Bubble host: mounted once (ribbon). */
export function SoonBubble() {
  return (
    <Show when={opened()} keyed>
      {(o) => <Bubble {...o} />}
    </Show>
  );
}

function Bubble(props: Opened) {
  let el!: HTMLDivElement;
  const [form, setForm] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [state, setState] = createSignal<"idle" | "busy" | "sent" | "failed">("idle");
  const close = () => setOpened(null);
  const onDown = (e: PointerEvent) => {
    if (!el.contains(e.target as Node) && !(e.target as Element).closest?.("[data-soon]")) close();
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  onMount(() => {
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
  });
  onCleanup(() => {
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", close);
  });
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!EMAIL.test(email().trim())) return;
    setState("busy");
    setState((await notifyByEmail(props.feature, props.label, email().trim())) ? "sent" : "failed");
  };
  return (
    <Portal>
      <div ref={el} class="soon-bubble" role="dialog" aria-label={props.label} style={{ left: `${props.x}px`, top: `${props.y}px` }}>
        <strong>{props.label}</strong>
        <p>{tx(T.intro)}</p>
        <Show
          when={interestAvailable()}
          fallback={
            <button type="button" class="soon-vote" onClick={() => openExternal(ISSUES_URL)}>
              {tx(T.github)}
            </button>
          }
        >
          <InterestButton feature={props.feature} />
          <small class="soon-note">{tx(T.anonymous)}</small>
          <Show
            when={form()}
            fallback={
              <button type="button" class="soon-link" onClick={() => setForm(true)}>
                {tx(T.notify)}
              </button>
            }
          >
            <Show when={state() !== "sent"} fallback={<small class="soon-note">{tx(T.sent)}</small>}>
              <form class="soon-mail" onSubmit={submit}>
                <input type="email" required autocomplete="email" placeholder={tx(T.email)} value={email()} onInput={(e) => setEmail(e.currentTarget.value)} ref={(i) => queueMicrotask(() => i.focus())} />
                <button type="submit" disabled={state() === "busy" || !EMAIL.test(email().trim())}>
                  {tx(T.send)}
                </button>
              </form>
              <Show when={state() === "failed"}>
                <small class="soon-error">{tx(T.failed)}</small>
              </Show>
            </Show>
          </Show>
        </Show>
      </div>
    </Portal>
  );
}
