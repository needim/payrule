import { AlertDialog, AlertDialogTrigger } from "@ui-sdk/react/alert-dialog";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Download, RotateCcw, Trash2 } from "lucide-react";
import { useApp } from "./context.ts";
import { type Lang } from "./i18n.ts";
import { calendarFile, REMIND_BEFORE, type ReminderSetting } from "./ledger.ts";
import { ActionRow, Choice, Group, Line, Segmented } from "./ui.tsx";
import { Sheet, Confirmation } from "./sheet.tsx";

function download(name: string, text: string) {
	const url = URL.createObjectURL(new Blob([text], { type: "text/calendar" }));
	const link = Object.assign(document.createElement("a"), {
		href: url,
		download: name,
	});
	link.click();
	URL.revokeObjectURL(url);
}

export function SettingsSheet({
	open,
	onClose,
	request,
}: {
	open: boolean;
	onClose: () => void;
	request?: number;
}) {
	const { engine, today, f, state, dispatch } = useApp();
	const { t } = f;
	const reminder = state.reminder;
	const unit = reminder?.unit ?? "businessDays";
	const beforeLabel = (n: number) =>
		n === 0
			? t.remindOnDay
			: `${n} ${
					unit === "businessDays"
						? n === 1
							? t.businessDayBefore
							: t.businessDaysBefore
						: n === 1
							? t.dayBefore
							: t.daysBefore
				}`;

	const exportIcs = () =>
		download(
			"mini-wageso.ics",
			calendarFile(engine, state.entries, today, f.money),
		);

	return (
		<Sheet
			open={open}
			onClose={onClose}
			{...(request !== undefined && { request })}
			title={t.settings}
			closeLabel={t.close}
		>
			<Group>
				<Line label={t.language}>
					<Segmented<Lang>
						label={t.language}
						value={state.lang}
						onChange={(lang) => dispatch({ type: "lang", lang })}
						options={[
							{ value: "tr", label: "Türkçe" },
							{ value: "en", label: "English" },
						]}
					/>
				</Line>
			</Group>

			<Group
				note={
					state.calendarConflict === "change" ? (
						<span className="mw-error" role="alert">
							{t.calendarConflict}
						</span>
					) : (
						t.holidaysHint
					)
				}
			>
				<Line label={t.holidays}>
					<Switch
						checked={state.holidays}
						onCheckedChange={(on) => dispatch({ type: "holidays", on })}
					>
						<SwitchThumb />
					</Switch>
				</Line>
			</Group>

			<Group title={t.reminders} note={t.remindersHint}>
				<Line label={t.remindMe}>
					<Choice
						value={reminder ? String(reminder.before) : "off"}
						onChange={(value) =>
							dispatch({
								type: "reminder",
								reminder:
									value === "off" ? null : { before: Number(value), unit },
							})
						}
						options={[
							{ value: "off", label: t.remindOff },
							...REMIND_BEFORE.map((n) => ({
								value: String(n),
								label: beforeLabel(n),
							})),
						]}
					/>
				</Line>
				{reminder && reminder.before > 0 && (
					<Line label={t.countIn}>
						<Segmented<ReminderSetting["unit"]>
							label={t.countIn}
							value={reminder.unit}
							onChange={(next) =>
								dispatch({
									type: "reminder",
									reminder: { ...reminder, unit: next },
								})
							}
							options={[
								{ value: "businessDays", label: t.unitBusinessDays },
								{ value: "days", label: t.unitDays },
							]}
						/>
					</Line>
				)}
			</Group>

			<Group note={t.exportHint}>
				<ActionRow icon={Download} onPress={exportIcs}>
					{t.exportIcs}
				</ActionRow>
			</Group>

			<Group note={t.storedHere}>
				<AlertDialog>
					<AlertDialogTrigger className="mw-action">
						<RotateCcw size={18} aria-hidden="true" />
						<span>{t.resetSample}</span>
					</AlertDialogTrigger>
					<Confirmation
						title={t.samplePrompt}
						text={t.sampleReplace}
						confirm={t.sampleConfirm}
						danger
						onConfirm={() => {
							dispatch({ type: "sample", today }, t.loaded);
							onClose();
						}}
					/>
				</AlertDialog>
				<AlertDialog>
					<AlertDialogTrigger className="mw-action" data-danger>
						<Trash2 size={18} aria-hidden="true" />
						<span>{t.clearAll}</span>
					</AlertDialogTrigger>
					<Confirmation
						title={t.clearTitle}
						text={t.storedHere}
						confirm={t.clearConfirm}
						danger
						onConfirm={() => {
							dispatch({ type: "replace", entries: [] }, t.cleared);
							onClose();
						}}
					/>
				</AlertDialog>
			</Group>

			<p className="mw-about">
				{t.madeWith}{" "}
				<a href="https://payrule.ned.im" target="_blank" rel="noreferrer">
					PayRule
				</a>
				{" · "}
				{t.fullApp}:{" "}
				<a href="https://wageso.com" target="_blank" rel="noreferrer">
					wageso.com
				</a>
			</p>
		</Sheet>
	);
}
