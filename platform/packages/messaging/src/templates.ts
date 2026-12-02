// Localised transactional emails. NOTE: the Arabic and Urdu texts are drafts without a native reviewer.
export type Locale = "en" | "ar" | "ur";
export type EmailKind = "verify_email" | "reset_password" | "org_invite" | "absence" | "fee_invoice" | "fee_reminder" | "application_received" | "portal_invite";

const T: Record<Locale, Record<EmailKind, { subject: string; text: string }>> = {
  en: {
    verify_email: { subject: "Verify your email", text: "Verify your email: {link}\n\nIf you did not create this account you can ignore this message." },
    reset_password: { subject: "Reset your password", text: "Reset your password (valid for 1 hour): {link}\n\nIf you did not ask for this you can ignore this message; your password has not changed." },
    org_invite: { subject: "You are invited to join {org}", text: "You have been invited to join {org} on the platform. Accept the invitation (valid for 7 days): {link}\n\nSign in, or create an account with this email address, to accept. If you were not expecting this you can ignore this message." },
    absence: { subject: "{student} was marked absent on {date}", text: "{student} was marked absent from {klass} at {school} on {date}.\n\nIf you think this is a mistake, or {student} is unwell, please contact the school.\n\nYou receive this message because the school has your email address as a guardian contact." },
    fee_invoice: { subject: "Fee invoice for {student}: {item}", text: "{school} has issued an invoice for {student}.\n\n{item}\nAmount due: {amount}\nDue date: {date}\n\nPay securely by card: {link}\n\nIf you have already paid, or think this is a mistake, please contact the school." },
    fee_reminder: { subject: "Reminder: {item} for {student} is overdue", text: "This is a reminder from {school}: the following payment for {student} was due on {date} and is still outstanding.\n\n{item}\nAmount due: {amount}\n\nPay securely by card (this link replaces any earlier one): {link}\n\nIf you have already paid, or think this is a mistake, please contact the school." },
    application_received: { subject: "We received the application for {student}", text: "Thank you for applying to {school}. We received the application for {student} and will contact you soon.\n\nIf you did not submit this application, you can ignore this message." },
    portal_invite: { subject: "Your parent portal access for {student}", text: "{school} has invited you to its parent portal, where you can see attendance, grades and fees for {student}.\n\nAccept the invitation (valid for 14 days): {link}\n\nSign in, or create an account with this email address, to accept. If you were not expecting this you can ignore this message." },
  },
  ar: {
    verify_email: { subject: "تحقق من بريدك الإلكتروني", text: "تحقق من بريدك الإلكتروني: {link}\n\nإذا لم تنشئ هذا الحساب فيمكنك تجاهل هذه الرسالة." },
    reset_password: { subject: "إعادة تعيين كلمة المرور", text: "أعد تعيين كلمة المرور (صالح لمدة ساعة واحدة): {link}\n\nإذا لم تطلب ذلك فتجاهل هذه الرسالة؛ لم تتغير كلمة مرورك." },
    org_invite: { subject: "دعوة للانضمام إلى {org}", text: "تمت دعوتك للانضمام إلى {org} على المنصة. اقبل الدعوة (صالحة لمدة 7 أيام): {link}\n\nسجّل الدخول أو أنشئ حسابًا بهذا البريد الإلكتروني لقبولها. إذا لم تكن تتوقع ذلك فتجاهل هذه الرسالة." },
    absence: { subject: "تم تسجيل غياب {student} بتاريخ {date}", text: "تم تسجيل غياب {student} من فصل {klass} في {school} بتاريخ {date}.\n\nإذا كنت تعتقد أن هذا خطأ، أو أن {student} مريض، يرجى التواصل مع المدرسة.\n\nتصلك هذه الرسالة لأن المدرسة تحتفظ ببريدك الإلكتروني كجهة اتصال لولي الأمر." },
    fee_invoice: { subject: "فاتورة رسوم {student}: {item}", text: "أصدرت {school} فاتورة للطالب {student}.\n\n{item}\nالمبلغ المستحق: {amount}\nتاريخ الاستحقاق: {date}\n\nادفع بأمان بالبطاقة: {link}\n\nإذا كنت قد دفعت بالفعل، أو تعتقد أن هذا خطأ، يرجى التواصل مع المدرسة." },
    fee_reminder: { subject: "تذكير: رسوم {item} للطالب {student} متأخرة", text: "هذا تذكير من {school}: الدفعة التالية للطالب {student} كان موعدها {date} ولا تزال مستحقة.\n\n{item}\nالمبلغ المستحق: {amount}\n\nادفع بأمان بالبطاقة (هذا الرابط يحل محل أي رابط سابق): {link}\n\nإذا كنت قد دفعت بالفعل، أو تعتقد أن هذا خطأ، يرجى التواصل مع المدرسة." },
    application_received: { subject: "استلمنا طلب التقديم للطالب {student}", text: "شكراً لتقديمك إلى {school}. استلمنا طلب التقديم للطالب {student} وسنتواصل معك قريباً.\n\nإذا لم تقدّم هذا الطلب فيمكنك تجاهل هذه الرسالة." },
    portal_invite: { subject: "دعوة إلى بوابة أولياء الأمور للطالب {student}", text: "دعتك {school} إلى بوابة أولياء الأمور لمتابعة الحضور والدرجات والرسوم للطالب {student}.\n\nاقبل الدعوة (صالحة لمدة 14 يوماً): {link}\n\nسجّل الدخول أو أنشئ حساباً بهذا البريد الإلكتروني لقبولها. إذا لم تكن تتوقع ذلك فتجاهل هذه الرسالة." },
  },
  ur: {
    verify_email: { subject: "اپنے ای میل کی تصدیق کریں", text: "اپنے ای میل کی تصدیق کریں: {link}\n\nاگر آپ نے یہ اکاؤنٹ نہیں بنایا تو اس پیغام کو نظر انداز کر دیں۔" },
    reset_password: { subject: "پاس ورڈ ری سیٹ کریں", text: "اپنا پاس ورڈ ری سیٹ کریں (ایک گھنٹے کے لیے کارآمد): {link}\n\nاگر آپ نے یہ نہیں مانگا تو اس پیغام کو نظر انداز کر دیں؛ آپ کا پاس ورڈ تبدیل نہیں ہوا۔" },
    org_invite: { subject: "{org} میں شمولیت کی دعوت", text: "آپ کو پلیٹ فارم پر {org} میں شامل ہونے کی دعوت دی گئی ہے۔ دعوت قبول کریں (7 دن کے لیے کارآمد): {link}\n\nقبول کرنے کے لیے اسی ای میل پتے سے سائن ان کریں یا اکاؤنٹ بنائیں۔ اگر آپ کو اس کی توقع نہیں تھی تو اس پیغام کو نظر انداز کر دیں۔" },
    absence: { subject: "{student} کی {date} کو غیر حاضری درج ہوئی", text: "{student} کی {klass} ({school}) سے {date} کو غیر حاضری درج کی گئی۔\n\nاگر آپ کو لگتا ہے کہ یہ غلطی ہے، یا {student} بیمار ہے، تو براہ کرم اسکول سے رابطہ کریں۔\n\nآپ کو یہ پیغام اس لیے مل رہا ہے کہ اسکول کے پاس آپ کا ای میل سرپرست کے رابطے کے طور پر درج ہے۔" },
    fee_invoice: { subject: "{student} کی فیس کا بل: {item}", text: "{school} نے {student} کے لیے بل جاری کیا ہے۔\n\n{item}\nواجب الادا رقم: {amount}\nآخری تاریخ: {date}\n\nکارڈ سے محفوظ ادائیگی کریں: {link}\n\nاگر آپ پہلے ادا کر چکے ہیں، یا آپ کو لگتا ہے کہ یہ غلطی ہے، تو براہ کرم اسکول سے رابطہ کریں۔" },
    fee_reminder: { subject: "یاد دہانی: {student} کی {item} کی فیس واجب الادا ہے", text: "یہ {school} کی طرف سے یاد دہانی ہے: {student} کی درج ذیل ادائیگی {date} کو واجب تھی اور اب تک باقی ہے۔\n\n{item}\nواجب الادا رقم: {amount}\n\nکارڈ سے محفوظ ادائیگی کریں (یہ لنک پچھلے ہر لنک کی جگہ لیتا ہے): {link}\n\nاگر آپ پہلے ادا کر چکے ہیں، یا آپ کو لگتا ہے کہ یہ غلطی ہے، تو براہ کرم اسکول سے رابطہ کریں۔" },
    application_received: { subject: "{student} کی درخواست موصول ہو گئی", text: "{school} میں درخواست دینے کا شکریہ۔ ہمیں {student} کی درخواست مل گئی ہے اور ہم جلد آپ سے رابطہ کریں گے۔\n\nاگر آپ نے یہ درخواست نہیں دی تو اس پیغام کو نظر انداز کر دیں۔" },
    portal_invite: { subject: "{student} کے لیے والدین کے پورٹل کی دعوت", text: "{school} نے آپ کو والدین کے پورٹل پر مدعو کیا ہے جہاں آپ {student} کی حاضری، نمبر اور فیس دیکھ سکتے ہیں۔\n\nدعوت قبول کریں (14 دن کے لیے کارآمد): {link}\n\nقبول کرنے کے لیے اسی ای میل پتے سے سائن ان کریں یا اکاؤنٹ بنائیں۔ اگر آپ کو اس کی توقع نہیں تھی تو اس پیغام کو نظر انداز کر دیں۔" },
  },
};

export const isLocale = (x: unknown): x is Locale => x === "en" || x === "ar" || x === "ur";
/** "ar-SA,en;q=0.8" -> "ar". Anything unsupported is English. */
export function pickLocale(header: string | null | undefined): Locale {
  for (const part of String(header ?? "").split(",")) { const b = part.trim().split(/[;-]/)[0]!.toLowerCase(); if (isLocale(b)) return b; }
  return "en";
}

/** Values for the {placeholders} in a template. */
export type EmailVars = { link?: string; org?: string; student?: string; klass?: string; school?: string; date?: string; item?: string; amount?: string };
export function renderEmail(kind: EmailKind, locale: unknown, vars: EmailVars): { subject: string; text: string } {
  const t = T[isLocale(locale) ? locale : "en"][kind];
  const fill = (x: string) => x.replace(/\{(link|org|student|klass|school|date|item|amount)\}/g, (_m, k: keyof EmailVars) => vars[k] ?? ""); // one pass: a value containing "{link}" stays literal
  return { subject: fill(t.subject), text: fill(t.text) };
}
