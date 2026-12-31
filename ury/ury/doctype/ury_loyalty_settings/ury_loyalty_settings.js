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
