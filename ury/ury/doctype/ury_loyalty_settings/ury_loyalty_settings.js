frappe.ui.form.on("URY Loyalty Settings", {
	refresh(frm) {
		frappe
			.call("ury.ury.doctype.ury_loyalty_settings.ury_loyalty_settings.get_status")
			.then((r) => {
				const { choices = [], lines = [], no_access } = r.message || {};
				if (no_access) frm.page.set_indicator(__("No access"), "gray"); // not "Disabled"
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
		if (!frm.is_dirty()) {
			frappe.call("ury.loyalty.liability.closable").then(({ message: companies = [] }) => {
				if (companies.length) {
					frm.add_custom_button(__("Close Points Liability"), () => close_liability(companies));
				}
			});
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

function liability_table(esc, lines) {
	const rows = lines
		.map((line) => `<tr><td>${esc(line.account)}</td><td>${esc(line.debit)}</td><td>${esc(line.credit)}</td></tr>`)
		.join("");
	return `<table class="table table-bordered"><tr><th>${__("Account")}</th><th>${__("Debit")}</th><th>${__("Credit")}</th></tr>${rows}</table>`;
}

function liability_done(esc, message) {
	frappe.msgprint(esc(message.journal_entry || message.message || message.status));
}

// preview first, then one explicit action: the opening balance, a re-opening, or a posting that waits for a confirmation
function post_liability(companies) {
	const method = "ury.loyalty.liability.";
	const esc = (value) => frappe.utils.escape_html(String(value ?? ""));
	frappe.prompt(
		[
			{ fieldname: "company", label: __("Company"), fieldtype: "Select", options: companies, default: companies[0], reqd: 1 },
			{ fieldname: "as_of", label: __("Balance As Of"), fieldtype: "Date", default: frappe.datetime.get_today(), reqd: 1 },
			{
				fieldname: "opening_account",
				label: __("Charge the Opening Balance To"),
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
				let text = __("{0} points of {1} members, worth {2}. On the liability: {3}, posted before: {4}.", [
					out.points, out.members, out.value, out.target, out.posted,
				]);
				if (Number(out.other)) {
					text += "<p>" + __("Of the balance, {0} was not posted by this job. The whole balance of the account is taken as points.", [out.other]) + "</p>";
				}
				if (out.falls) {
					text = `<p><b>${__("This lowers the liability sharply. Confirm only if the points are really gone.")}</b></p>` + text;
				}
				frappe.confirm(text + liability_table(esc, out.lines), () =>
					frappe
						.call({
							method: method + "post_opening",
							args: { ...values, confirmed: out.falls ? out.target : null },
							freeze: true,
						})
						.then(({ message }) => liability_done(esc, message))
				);
			}),
		__("Post Points Liability"),
		__("Preview")
	);
}

// the liability is no longer kept: give the balance back, after a preview
function close_liability(companies) {
	const method = "ury.loyalty.liability.";
	const esc = (value) => frappe.utils.escape_html(String(value ?? ""));
	frappe.prompt(
		[
			{ fieldname: "company", label: __("Company"), fieldtype: "Select", options: companies, default: companies[0], reqd: 1 },
			{ fieldname: "as_of", label: __("Posting As Of"), fieldtype: "Date", default: frappe.datetime.get_today(), reqd: 1 },
			{
				fieldname: "account",
				label: __("Give the Balance Back To"),
				fieldtype: "Link",
				options: "Account",
				description: __("Empty: the row's Charged When Earned account."),
			},
		],
		(values) =>
			frappe.call(method + "preview_closing", values).then(({ message: out }) => {
				if (out.status !== "preview") {
					frappe.msgprint(esc(out.message));
					return;
				}
				frappe.confirm(__("Post this closing entry?") + liability_table(esc, out.lines), () =>
					frappe
						.call({ method: method + "post_closing", args: values, freeze: true })
						.then(({ message }) => liability_done(esc, message))
				);
			}),
		__("Close Points Liability"),
		__("Preview")
	);
}
