import { reactive } from "vue";
import { lang } from "../i18n";

// What the header says about the open kitchen screen.
export const kitchenStatus = reactive({ state: "", orders: null, hidden: 0, lateHidden: "" });

// Only English and Arabic have catalogues; an unexpected language tag would throw here.
const format = new Intl.DateTimeFormat(lang === "ar" ? "ar-u-nu-latn" : "en", {
  hour: "numeric",
  minute: "2-digit",
});
export const clock = (date) => format.format(date);
