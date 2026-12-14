// The app's two languages. Sentences about a schedule come from PayRule's own locales
// (`describeRule` with `trLocale` or `enLocale`); the rest is this table.
import { describeRule, enLocale, type Rule, trLocale } from "payrule";
import { forIntl } from "./dates.ts";
import type { Status } from "./ledger.ts";
import type { Kind, Repeat, Roll } from "./model.ts";

export type Lang = "tr" | "en";

export const sign = (kind: Kind) => (kind === "income" ? "+" : "−");

const en = {
	payments: "Payments",
	payment: "Installment",
	around: "Payments before and after",
	showEarlier: "Show earlier ones",
	toTop: "Back to top",
	leftThisMonth: "Left over this month",
	of: "/",
	dismiss: "Cancel",
	nextDates: "Next dates",
	fewer: "Fewer payments",
	more: "More payments",
	about: "About",
	add: "Add",
	settings: "Settings",
	tabs: "Views",
	tabMonth: "Month",
	tabCalendar: "Calendar",
	tabForecast: "Forecast",
	tabData: "Data",
	previousMonth: "Previous month",
	nextMonth: "Next month",
	today: "Today",
	income: "Income",
	expense: "Expense",
	left: "Left over",
	received: "received",
	spent: "paid",
	planned: "planned",
	everyone: "Everyone",
	people: "Person",
	overdue: "Overdue",
	nothingThisMonth: "Nothing is due this month.",
	nothingThatDay: "Nothing is due on this day.",
	noEntries: "No entries yet. Add an income or an expense to start.",
	markPaid: "Mark paid",
	markUnpaid: "Mark unpaid",
	paid: "Paid",
	open: "Open",
	moved: "moved",
	rolled: "rolled",
	edited: "edited",
	amount: "Amount",
	date: "Date",
	dueDate: "Due",
	ruleDate: "Rule's date",
	provisional:
		"That year's holidays aren't announced yet, so this due date may still move.",
	status: "Status",
	schedule: "Schedule",
	once: "One time",
	changeAmount: "Change amount",
	moveDate: "Move date",
	cancel: "Cancel payment",
	restore: "Restore",
	undoEdits: "Undo edits",
	editEntry: "Edit entry",
	onlyThis: "Only this one",
	thisAndFollowing: "This and following",
	applyTo: "Apply to",
	save: "Save",
	back: "Back",
	close: "Close",
	newAmount: "New amount",
	newDate: "New date",
	invalidDate: "Enter a valid date.",
	cancelOne: "This payment is skipped. The rest stay.",
	cancelFollowing: "The series ends before this payment.",
	cancelPaid: (count: number, amount: string) =>
		`Your totals will exclude ${count} ${count === 1 ? "payment" : "payments"} marked paid (${amount}).`,
	cancelAllDates:
		"This ends the series before its first payment. You can still edit or delete the entry in Data.",
	noPayments: "Entries with no payments",
	confirmCancel: "Cancel it",
	newEntry: "New entry",
	editing: "Edit entry",
	type: "Type",
	name: "Name",
	namePlaceholder: "Rent, salary, internet…",
	startDate: "First date",
	repeat: "Repeats",
	roll: "On a day off",
	count: "Number of payments",
	wholeCount: "Enter a whole number from 0 to 600.",
	countNone: "No end",
	previewThrough: (date: string) => `Preview through ${date}`,
	firstDue: "First payment due",
	firstAmount: "First payment amount",
	priceConflict:
		"A scheduled price change would replace this amount before the first payment. Change the schedule first, then edit the payment amount.",
	paidConflict:
		"The remaining payments are already paid. Open a payment to correct its amount.",
	pastConflict:
		"A later installment was due in the past. Choose “Only this one” to leave it unchanged.",
	personHistory: (before: string, after: string) =>
		`All payments, including past and paid ones, will move from ${before} to ${after}. This changes their individual totals.`,
	kindHistory:
		"Changing income or expense also changes past totals, including payments already marked paid.",
	historyTitle: "Apply changes to every payment?",
	historyConfirm: "Apply to all payments",
	willChange: (count: number) =>
		`${count} ${count === 1 ? "payment changes" : "payments change"}`,
	willAdd: "added",
	willRemove: "removed",
	noChange: "No changes to amounts or dates in this period.",
	endedNote:
		"This series has ended; only its name, type and person can change.",
	delete: "Delete entry",
	deleteTitle: "Delete this entry?",
	deleteText:
		"The entry and every payment of it, paid ones included, are removed.",
	deleteConfirm: "Delete forever",
	create: "Add entry",
	language: "Language",
	holidays: "Turkish public holidays",
	holidaysHint:
		"Business days exclude fixed holidays every year and religious holidays for 2025–2027.",
	exportIcs: "Export calendar (.ics)",
	exportHint: "The next 12 months of due dates, for any calendar app.",
	resetSample: "Load the sample household",
	samplePrompt: "Replace your entries?",
	sampleReplace:
		"Loading the sample replaces all current entries and their payment history.",
	sampleConfirm: "Replace all",
	clearAll: "Delete everything",
	clearTitle: "Delete every entry?",
	clearConfirm: "Delete all entries",
	storedHere: "Everything is stored in this browser only.",
	undo: "Undo",
	saved: "Saved",
	notSaved: "Not saved",
	saveFailed: "Couldn’t save. Changes are only in this tab.",
	retry: "Try again",
	outdated:
		"Another tab changed the ledger. Reload to see the latest payments.",
	reload: "Reload",
	stale:
		"Another tab changed the stored data. This tab is unsaved. In Data, select Everyone and copy the entries and settings before reloading.",
	deleted: "Entry deleted",
	markedPaid: "Marked paid",
	markedUnpaid: "Marked unpaid",
	cancelled: "Cancelled",
	restored: "Restored",
	loaded: "Sample household loaded",
	cleared: "Everything deleted",
	forecastTitle: "The year ahead",
	forecastHint:
		"What the schedules add up to, month by month, from this month on.",
	month: "Month",
	net: "Net",
	running: "Running",
	dataTitle: "Stored data",
	dataHint:
		"Everyone includes all entries, their PayRule series and your settings in this tab. Select an entry to copy it separately.",
	copy: "Copy",
	copyFailed: "Copy failed",
	copied: "Copied",
	entry: "Entry",
	orphans: (count: number) =>
		count === 1
			? "1 edit no longer matches a payment date."
			: `${count} edits no longer match a payment date.`,
	holiday: "Holiday",
	madeWith: "A demo of",
	fullApp: "The full app",
	required: "Give it a name.",
	wholeAmount: "Enter 1 to 999,999,999 whole liras without kuruş.",
	reminders: "Reminders",
	remindersHint:
		"From the reminder date, each unpaid payment shows how many days are left. Business days skip weekends and, when enabled, public holidays.",
	remindMe: "Remind me",
	remindOff: "Off",
	remindOnDay: "On the due date",
	dayBefore: "day before",
	daysBefore: "days before",
	businessDayBefore: "business day before",
	businessDaysBefore: "business days before",
	countIn: "Count in",
	unitDays: "Days",
	unitBusinessDays: "Business days",
	next: "next",
	nextPayment: "Next payment",
	dueIn: "Due in",
	day: "day",
	days: "days",
	businessDay: "business day",
	businessDays: "business days",
	defer: "Pay it at the end",
	deferText:
		"This payment is skipped and the plan gets one more after its last, for the same amount, so as many are still left to pay.",
	deferAdded: "Added payment",
	confirmDefer: "Move it to the end",
	deferred: "Moved to the end",
	replacementDue: "Replacement due",
	deferredNote:
		"This installment already has a payment on another date. Restoring it here would count it twice.",
	scheduleConflict:
		"This schedule would lose a payment or overwrite an edit. Choose a different schedule.",
	calendarConflict:
		"Holiday setting unchanged. This would change the payment count, move a paid installment to another month or overwrite an edit.",
	calendarRestored:
		"Undo also restored the holiday setting to keep all payments and edits.",
	newer: "Your saved data needs a newer Mini Wageso.",
	unreadable: "Mini Wageso could not read your saved data.",
	temporary: "This is the sample household. Changes disappear when you reload.",
	sampleSaved: "Sample updated",
	sampleTitle: "Sample data",
};

type Strings = typeof en;

const tr: Strings = {
	payments: "Ödemeler",
	payment: "Taksit",
	around: "Önceki ve sonraki ödemeler",
	showEarlier: "Daha eskileri göster",
	toTop: "Başa dön",
	leftThisMonth: "Bu ay kalan",
	of: "/",
	dismiss: "Vazgeç",
	nextDates: "Sonraki tarihler",
	fewer: "Daha az ödeme",
	more: "Daha çok ödeme",
	about: "Hakkında",
	add: "Ekle",
	settings: "Ayarlar",
	tabs: "Görünümler",
	tabMonth: "Ay",
	tabCalendar: "Takvim",
	tabForecast: "Akış",
	tabData: "Veri",
	previousMonth: "Önceki ay",
	nextMonth: "Sonraki ay",
	today: "Bugün",
	income: "Gelir",
	expense: "Gider",
	left: "Kalan",
	received: "alındı",
	spent: "ödendi",
	planned: "planlanan",
	everyone: "Herkes",
	people: "Kişi",
	overdue: "Gecikenler",
	nothingThisMonth: "Bu ay vadesi gelen bir şey yok.",
	nothingThatDay: "Bu gün vadesi gelen bir şey yok.",
	noEntries: "Henüz kayıt yok. Başlamak için bir gelir ya da gider ekle.",
	markPaid: "Ödendi işaretle",
	markUnpaid: "Ödenmedi yap",
	paid: "Ödendi",
	open: "Aç",
	moved: "taşındı",
	rolled: "kaydı",
	edited: "değişti",
	amount: "Tutar",
	date: "Tarih",
	dueDate: "Vade",
	ruleDate: "Kuralın günü",
	provisional:
		"O yılın bayram tarihleri henüz açıklanmadı; vade tarihi değişebilir.",
	status: "Durum",
	schedule: "Tekrar",
	once: "Tek seferlik",
	changeAmount: "Tutarı değiştir",
	moveDate: "Tarihi taşı",
	cancel: "Ödemeyi iptal et",
	restore: "Geri getir",
	undoEdits: "Düzenlemeleri geri al",
	editEntry: "Kaydı düzenle",
	onlyThis: "Yalnızca bu",
	thisAndFollowing: "Bu ve sonrakiler",
	applyTo: "Uygula",
	save: "Kaydet",
	back: "Geri",
	close: "Kapat",
	newAmount: "Yeni tutar",
	newDate: "Yeni tarih",
	invalidDate: "Geçerli bir tarih gir.",
	cancelOne: "Bu ödeme atlanır. Diğerleri kalır.",
	cancelFollowing: "Seri bu ödemeden önce biter.",
	cancelPaid: (count, amount) =>
		`Ödendi olarak işaretlenen ${count} ödeme (${amount}) toplamlardan düşecek.`,
	cancelAllDates:
		"Seri ilk ödemeden önce biter. Kaydı Veri sekmesinden düzenleyebilir veya silebilirsin.",
	noPayments: "Ödemesi olmayan kayıtlar",
	confirmCancel: "İptal et",
	newEntry: "Yeni kayıt",
	editing: "Kaydı düzenle",
	type: "Tür",
	name: "Ad",
	namePlaceholder: "Kira, maaş, internet…",
	startDate: "İlk tarih",
	repeat: "Tekrar",
	roll: "Tatile denk gelirse",
	count: "Ödeme sayısı",
	wholeCount: "0 ile 600 arasında bir tam sayı gir.",
	countNone: "Bitiş yok",
	previewThrough: (date) => `Önizleme · ${date} sonuna kadar`,
	firstDue: "İlk ödeme vadesi",
	firstAmount: "İlk ödeme tutarı",
	priceConflict:
		"Planlı tutar değişikliği ilk ödemeden önce bu tutarın yerini alacak. Önce takvimi değiştir, sonra ödemenin tutarını düzenle.",
	paidConflict:
		"Kalan taksitler zaten ödenmiş. Tutarı düzeltmek için ilgili ödemeyi aç.",
	pastConflict:
		"Sonraki taksitlerden birinin vadesi geçmiş. Onu değiştirmemek için yalnızca bu ödemeyi seç.",
	personHistory: (before, after) =>
		`Geçmiş ve ödenmiş taksitler dahil tüm ödemeler artık ${before} yerine ${after} adına kaydedilecek. İkisinin de kişisel toplamları değişecek.`,
	kindHistory:
		"Gelir ve gider türünü değiştirmek, ödenmiş tutarlar dahil geçmiş ayların toplamlarını da değiştirir.",
	historyTitle: "Değişiklikler tüm ödemelere uygulansın mı?",
	historyConfirm: "Tüm ödemelere uygula",
	willChange: (count) => `${count} ödeme değişir`,
	willAdd: "eklenir",
	willRemove: "kalkar",
	noChange: "Bu dönemde tutar ve tarihler değişmiyor.",
	endedNote: "Bu seri bitmiş; yalnızca adı, türü ve kişisi değişebilir.",
	delete: "Kaydı sil",
	deleteTitle: "Bu kayıt silinsin mi?",
	deleteText: "Kayıt ve ödenenler dahil bütün ödemeleri kaldırılır.",
	deleteConfirm: "Kalıcı olarak sil",
	create: "Kaydı ekle",
	language: "Dil",
	holidays: "Türkiye resmî tatilleri",
	holidaysHint:
		"Sabit tatiller her yıl, dini bayramlar ise 2025–2027 arasında iş günü sayılmaz.",
	exportIcs: "Takvimi dışa aktar (.ics)",
	exportHint:
		"Önümüzdeki 12 ayın vadeleri, herhangi bir takvim uygulaması için.",
	resetSample: "Örnek haneyi yükle",
	samplePrompt: "Kayıtların değiştirilsin mi?",
	sampleReplace:
		"Örnek hane yüklenince mevcut tüm kayıtların ve ödeme geçmişin silinir.",
	sampleConfirm: "Tümünü değiştir",
	clearAll: "Her şeyi sil",
	clearTitle: "Bütün kayıtlar silinsin mi?",
	clearConfirm: "Bütün kayıtları sil",
	storedHere: "Her şey yalnızca bu tarayıcıda saklanır.",
	undo: "Geri al",
	saved: "Kaydedildi",
	notSaved: "Kaydedilemedi",
	saveFailed: "Kaydedilemedi. Değişiklikler yalnızca bu sekmede.",
	retry: "Tekrar dene",
	outdated:
		"Kayıtlar başka bir sekmede değişti. Güncel ödemeleri görmek için yenile.",
	reload: "Yenile",
	stale:
		"Başka bir sekmede kayıtlar değişti. Buradaki değişiklikler kaydedilmedi. Yenilemeden önce Veri sekmesinde Herkes’i seçip kayıtları ve ayarları kopyala.",
	deleted: "Kayıt silindi",
	markedPaid: "Ödendi işaretlendi",
	markedUnpaid: "Ödenmedi yapıldı",
	cancelled: "İptal edildi",
	restored: "Geri getirildi",
	loaded: "Örnek hane yüklendi",
	cleared: "Her şey silindi",
	forecastTitle: "Önümüzdeki yıl",
	forecastHint: "Tekrarların bu aydan itibaren ay ay neye vardığı.",
	month: "Ay",
	net: "Net",
	running: "Birikimli",
	dataTitle: "Saklanan veri",
	dataHint:
		"Herkes seçiliyken bu sekmedeki tüm kayıtları, PayRule serilerini ve ayarları görürsün. Tek bir kaydı kopyalamak için onu seç.",
	copy: "Kopyala",
	copyFailed: "Kopyalanamadı",
	copied: "Kopyalandı",
	entry: "Kayıt",
	orphans: (count) =>
		`${count} düzenleme artık bir ödeme tarihiyle eşleşmiyor.`,
	holiday: "Tatil",
	madeWith: "Bir demo:",
	fullApp: "Uygulamanın tamamı",
	required: "Bir ad ver.",
	wholeAmount: "Kuruş kullanmadan 1 ile 999.999.999 arasında tam lira gir.",
	reminders: "Hatırlatmalar",
	remindersHint:
		"Hatırlatma günü geldiğinde ödenmemiş kayıtların yanında vadeye kaç gün kaldığını görürsün. Hafta sonları ve ayar açıksa resmî tatiller iş günü sayılmaz.",
	remindMe: "Hatırlat",
	remindOff: "Kapalı",
	remindOnDay: "Vade günü",
	dayBefore: "gün önce",
	daysBefore: "gün önce",
	businessDayBefore: "iş günü önce",
	businessDaysBefore: "iş günü önce",
	countIn: "Sayım",
	unitDays: "Gün",
	unitBusinessDays: "İş günü",
	next: "sıradaki",
	nextPayment: "Sıradaki ödeme",
	dueIn: "Vadeye kalan",
	day: "gün",
	days: "gün",
	businessDay: "iş günü",
	businessDays: "iş günü",
	defer: "Sona ertele",
	deferText:
		"Bu ödeme atlanır ve planın sonuna aynı tutarda bir ödeme eklenir; ödenecek ödeme sayısı değişmez.",
	deferAdded: "Eklenen ödeme",
	confirmDefer: "Sona ertele",
	deferred: "Sona ertelendi",
	replacementDue: "Yeni vade",
	deferredNote:
		"Bu taksit başka bir tarihte kayıtlı. Burada geri getirirsen iki kez sayılır.",
	scheduleConflict:
		"Bu plan bir ödemenin kaybolmasına veya bir düzenlemenin silinmesine yol açıyor. Farklı bir plan seç.",
	calendarConflict:
		"Tatil ayarı değişmedi. Bu işlem ödeme sayısını veya ödenmiş bir taksitin ayını değiştirir ya da bir düzenlemeyi siler.",
	calendarRestored:
		"Ödemelerin ve düzenlemelerin korunması için tatil ayarı da geri alındı.",
	newer:
		"Kayıtlarını açmak için Mini Wageso’nun daha yeni bir sürümü gerekiyor.",
	unreadable: "Mini Wageso kayıtlarını okuyamadı.",
	temporary: "Örnek hanede yaptığın değişiklikler sayfa yenilenince silinir.",
	sampleSaved: "Örnek hane güncellendi",
	sampleTitle: "Örnek veriler",
};

const STRINGS: Record<Lang, Strings> = { en, tr };

export const REPEAT_LABELS: Record<Lang, Record<Repeat, string>> = {
	en: {
		once: "One time",
		weekly: "Every week",
		biweekly: "Every 2 weeks",
		monthly: "Every month, same day",
		monthEnd: "Last day of the month",
		firstBusinessDay: "First business day of the month",
		lastBusinessDay: "Last business day of the month",
		yearly: "Every year",
	},
	tr: {
		once: "Tek seferlik",
		weekly: "Her hafta",
		biweekly: "2 haftada bir",
		monthly: "Her ay, aynı gün",
		monthEnd: "Ayın son günü",
		firstBusinessDay: "Ayın ilk iş günü",
		lastBusinessDay: "Ayın son iş günü",
		yearly: "Her yıl",
	},
};

export const ROLL_LABELS: Record<Lang, Record<Roll, string>> = {
	en: {
		none: "Stays",
		following: "Next business day",
		preceding: "Previous business day",
	},
	tr: {
		none: "Kalır",
		following: "Sonraki iş günü",
		preceding: "Önceki iş günü",
	},
};

export const STATUS_LABELS: Record<Lang, Record<Status, string>> = {
	en: {
		paid: "paid",
		overdue: "overdue",
		today: "today",
		upcoming: "upcoming",
		cancelled: "cancelled",
	},
	tr: {
		paid: "ödendi",
		overdue: "gecikti",
		today: "bugün",
		upcoming: "bekliyor",
		cancelled: "iptal",
	},
};

const locale = (lang: Lang) => (lang === "tr" ? "tr-TR" : "en-GB");

const formats = new Map<string, Intl.DateTimeFormat>();
function dateFormat(lang: Lang, options: Intl.DateTimeFormatOptions) {
	const key = lang + JSON.stringify(options);
	let format = formats.get(key);
	if (!format) {
		format = new Intl.DateTimeFormat(locale(lang), {
			...options,
			timeZone: "UTC",
		});
		formats.set(key, format);
	}
	return format;
}

export interface Formatters {
	lang: Lang;
	locale: string;
	t: Strings;
	money: (amount: number) => string;
	/** For a narrow place: "₺9,400" as it is, "₺1.2B" from `from` on (six digits). */
	shortMoney: (amount: number, from?: number) => string;
	/** "11 Dec"; with `year`, "11 Dec 2023". */
	day: (date: string, year?: boolean) => string;
	/** "Fri 11 Dec 2026" */
	fullDay: (date: string) => string;
	/** "Fri" */
	weekday: (date: string) => string;
	relativeDay: (days: number) => string;
	/** "Dec" */
	monthName: (date: string) => string;
	/** "December 2026" */
	month: (month: string) => string;
	/** "Dec 26" */
	shortMonth: (month: string) => string;
	sentence: (rule: Rule | null, start: string) => string;
}

export function formatters(lang: Lang, temporary = false): Formatters {
	const text = STRINGS[lang];
	const t = temporary
		? {
				...text,
				saved: text.sampleSaved,
				storedHere: text.temporary,
				dataTitle: text.sampleTitle,
			}
		: text;
	const currency = new Intl.NumberFormat(locale(lang), {
		style: "currency",
		currency: "TRY",
		currencyDisplay: "narrowSymbol",
		maximumFractionDigits: 0,
	});
	const relative = new Intl.RelativeTimeFormat(locale(lang), {
		numeric: "auto",
	});
	const compact = new Intl.NumberFormat(locale(lang), {
		style: "currency",
		currency: "TRY",
		currencyDisplay: "narrowSymbol",
		notation: "compact",
		maximumFractionDigits: 1,
	});
	return {
		lang,
		locale: locale(lang),
		t,
		money: (amount) => currency.format(amount),
		shortMoney: (amount, from = 100_000) =>
			(Math.abs(amount) < from ? currency : compact).format(amount),
		day: (date, year) =>
			dateFormat(lang, {
				day: "numeric",
				month: "short",
				...(year && { year: "numeric" }),
			}).format(forIntl(date)),
		fullDay: (date) =>
			dateFormat(lang, {
				weekday: "short",
				day: "numeric",
				month: "short",
				year: "numeric",
			}).format(forIntl(date)),
		weekday: (date) =>
			dateFormat(lang, { weekday: "short" }).format(forIntl(date)),
		relativeDay: (days) => relative.format(days, "day"),
		monthName: (date) =>
			dateFormat(lang, { month: "short" }).format(forIntl(date)),
		month: (month) =>
			dateFormat(lang, { month: "long", year: "numeric" }).format(
				forIntl(`${month}-01`),
			),
		shortMonth: (month) =>
			dateFormat(lang, { month: "short", year: "2-digit" }).format(
				forIntl(`${month}-01`),
			),
		sentence: (rule, start) =>
			rule
				? describeRule(rule, {
						start,
						locale: lang === "tr" ? trLocale : enLocale,
					})
				: t.once,
	};
}
