frappe.ui.form.on("URY Loyalty Settings", {
	refresh(frm) {
		frappe
			.call("ury.ury.doctype.ury_loyalty_settings.ury_loyalty_settings.get_status")
			.then((r) => {
				const { choices = [], lines = [] } = r.message || {};
				frm.set_df_property("mode", "options", choices);
				frm.refresh_field("mode");
				const html = lines
					.map(
						(line) =>
							`<div><span class="indicator ${line.ok ? "green" : "orange"}">${frappe.utils.escape_html(line.text)}</span></div>`
					)
					.join("");
				frm.get_field("status_html").$wrapper.html(html);
			});
		const owed = (frm.doc.company_accounting || []).filter((row) => row.method === "Liability when earned");
		if (owed.length && !frm.is_dirty()) {
			frm.add_custom_button(__("Post Points Liability"), () => post_liability(owed.map((row) => row.company)));
		}
	},
	// a change of loyalty system says what members hold in the old one before it is saved
	before_save(frm) {
		const mode = frm.doc.enabled ? frm.doc.provider || "erpnext" : "off";
		return frappe
			.call("ury.ury.doctype.ury_loyalty_settings.ury_loyalty_settings.left_behind", { mode })
			.then(({ message: lines = [] }) => {
				if (!lines.length) return;
				const text = [__("Members keep these points in the system you are leaving, and nothing is moved. Change anyway?")]
					.concat(lines.map(frappe.utils.escape_html))
					.join("<br>");
				return new Promise((resolve) =>
					frappe.confirm(text, resolve, () => {
						frappe.validated = false;
						resolve();
					})
				);
			});
	},
	mode(frm) {
		const mode = frm.doc.mode;
		if (!mode) return;
		frm.set_value("enabled", mode === "off" ? 0 : 1);
		if (mode !== "off") frm.set_value("provider", mode);
	},
});

frappe.ui.form.on("URY Loyalty Company Accounting", {
	// a suggestion only: the method is the company's choice
	nature(frm, cdt, cdn) {
		const row = frappe.get_doc(cdt, cdn);
		const method = row.nature === "Goodwill gift" ? __("Discount when used") : __("Liability when earned");
		frappe.show_alert({ message: __("Suggested accounting: {0}. Your accountant decides.", [method]), indicator: "blue" });
	},
});

// preview first, then one explicit action: the opening balance, or a re-opening after a change of loyalty system
function post_liability(companies) {
	const method = "ury.loyalty.liability.";
	const esc = (value) => frappe.utils.escape_html(String(value ?? ""));
	frappe.prompt(
		[
			{ fieldname: "company", label: __("Company"), fieldtype: "Select", options: companies, default: companies[0], reqd: 1 },
			{ fieldname: "as_of", label: __("Balance As Of"), fieldtype: "Date", default: frappe.datetime.get_today(), reqd: 1 },
			{
				fieldname: "opening_account",
				label: __("Charge the Balance To"),
				fieldtype: "Link",
				options: "Account",
				description: __("Empty: the row's Charged When Earned account. Your accountant may prefer an equity account."),
			},
		],
		(values) =>
			frappe.call(method + "preview", values).then(({ message: out }) => {
				if (out.status !== "preview") {
					frappe.msgprint(esc(out.message));
					return;
				}
				const lines = out.lines
					.map((line) => `<tr><td>${esc(line.account)}</td><td>${esc(line.debit)}</td><td>${esc(line.credit)}</td></tr>`)
					.join("");
				const text = __("{0} points of {1} members, worth {2}. On the liability: {3}, posted before: {4}.", [
					out.points, out.members, out.value, out.target, out.posted,
				]);
				const table = `<table class="table table-bordered"><tr><th>${__("Account")}</th><th>${__("Debit")}</th><th>${__("Credit")}</th></tr>${lines}</table>`;
				frappe.confirm(text + table, () =>
					frappe
						.call({ method: method + "post_opening", args: values, freeze: true })
						.then(({ message }) => frappe.msgprint(esc(message.journal_entry || message.message || message.status)))
				);
			}),
		__("Post Points Liability"),
		__("Preview")
	);
}
