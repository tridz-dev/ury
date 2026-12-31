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
