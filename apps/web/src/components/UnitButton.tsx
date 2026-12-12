import { t } from "../i18n.ts";

/** Unit shown as a small button: a click switches to the next unit (mass, inertia). */
export function UnitButton(props: { unit: string; onClick: () => void; class?: string }) {
  return (
    <button
      type="button"
      class={props.class ?? "meas-unit"}
      title={t("meas.unitSwitch")}
      aria-label={`${t("meas.unitSwitch")} (${props.unit})`}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick();
      }}
    >
      {props.unit}
    </button>
  );
}
