frappe.ui.form.on("URY Loyalty Settings", {
	onload(frm) {
		frappe
			.call("ury.ury.doctype.ury_loyalty_settings.ury_loyalty_settings.get_provider_names")
			.then((r) => frm.set_df_property("provider", "options", (r.message || []).join("\n")));
	},
});
