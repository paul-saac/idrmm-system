import { manilaDate, queueOfflinePurchase } from "./storage.js";

const purchaseFileTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const megabyte = 1024 * 1024;
const price = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });

export function openOfflinePurchase(project, prior, onSaved) {
  if (!project?.canRecordPurchases) return;
  const dialog = document.getElementById("offline-material-purchase");
  if (dialog.open) return;
  const form = dialog.querySelector("form"), date = form.elements.date, holder = form.querySelector("[data-items]");
  const submit = form.querySelector("[type=submit]"), error = form.querySelector("[data-error]");
  const rows = [];
  const today = manilaDate();
  const planned = project.plannedPurchaseMaterials ?? [];
  dialog.querySelector("[data-project-name]").textContent = project.name;
  date.max = today;
  date.value = prior?.date ?? today;
  holder.replaceChildren();
  error.textContent = "";
  submit.disabled = false;

  function updateItems() {
    rows.forEach(({ root, remove }, index) => {
      root.querySelector("legend").textContent = `Item ${index + 1}`;
      remove.hidden = rows.length === 1;
    });
    form.querySelector("[data-add]").disabled = rows.length >= 50;
  }

  function addRow(saved = {}) {
    const root = document.getElementById("offline-purchase-item").content.firstElementChild.cloneNode(true);
    const inputs = Object.fromEntries([...root.querySelectorAll("[name]")].map(input => [input.name, input]));
    for (const [name, input] of Object.entries(inputs)) if (saved[name] !== undefined) input.value = saved[name];
    inputs.receivedDate.max = today;
    inputs.receivedDate.value ||= date.value;
    const planner = root.querySelector("[data-planned]");
    root.querySelector("[data-plan]").hidden = !planned.length;
    planner.append(new Option("Choose a material", ""));
    for (const item of planned) planner.append(new Option(`${item.name} · ${item.taskName}`, item.key));
    planner.onchange = () => {
      const item = planned.find(material => material.key === planner.value);
      if (!item) return;
      inputs.material.value = item.name;
      inputs.unit.value = item.unit;
    };

    function update() {
      const awaiting = inputs.deliveryChoice.value === "awaiting";
      const partial = inputs.deliveryChoice.value === "partial";
      for (const [input, show, required] of [[inputs.received, partial, partial], [inputs.receivedDate, !awaiting, !awaiting], [inputs.expectedDate, awaiting || partial, false]]) {
        input.parentElement.hidden = !show;
        input.disabled = !show;
        input.required = required;
      }
      inputs.expectedDate.min = date.value;
      inputs.price.value = price.format(Number(inputs.quantity.value) * Number(inputs.unitPrice.value));
      const exceeds = partial && !!inputs.received.value && Number(inputs.received.value) >= Number(inputs.quantity.value);
      inputs.received.setCustomValidity(exceeds ? "Enter less than the purchased quantity for a partial delivery." : "");
    }
    root.addEventListener("input", update);

    const files = [...(saved.files ?? [])], picker = root.querySelector("[data-files]"), list = root.querySelector("[data-file-list]");
    function renderFiles() {
      list.replaceChildren(...files.map((file, index) => {
        const entry = document.createElement("li"), name = document.createElement("span"), remove = document.createElement("button");
        name.textContent = file.name;
        remove.type = "button";
        remove.className = "remove";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.onclick = () => { files.splice(index, 1); renderFiles(); };
        entry.append(name, remove);
        return entry;
      }));
    }
    picker.onchange = () => {
      const added = [...picker.files];
      picker.value = "";
      if (files.length + added.length > 10 || added.some(file => !purchaseFileTypes.includes(file.type) || !file.size || file.size > 10 * megabyte)) {
        error.textContent = "Attach up to 10 JPG, PNG, WebP, or PDF files per item, up to 10 MB each.";
        return;
      }
      error.textContent = "";
      files.push(...added);
      renderFiles();
    };
    const remove = root.querySelector("[data-remove]");
    const row = { root, inputs, remove, files, update };
    remove.onclick = () => { rows.splice(rows.indexOf(row), 1); root.remove(); updateItems(); };
    rows.push(row);
    holder.append(root);
    update(); renderFiles(); updateItems();
  }

  for (const item of prior?.items ?? [{}]) addRow(item);
  date.onchange = () => rows.forEach(row => row.update());
  form.querySelector("[data-add]").onclick = () => addRow();
  dialog.querySelectorAll("[data-close]").forEach(button => { button.onclick = () => dialog.close(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    error.textContent = "";
    if (rows.flatMap(row => row.files).reduce((bytes, file) => bytes + file.size, 0) > 18 * megabyte) {
      error.textContent = "Keep combined purchase attachments below 18 MB.";
      return;
    }
    const items = rows.map(({ inputs, files }) => ({ ...Object.fromEntries(Object.entries(inputs)
      .filter(([, input]) => !input.disabled).map(([key, input]) => [key, input.value.trim()])),
      price: (Number(inputs.quantity.value) * Number(inputs.unitPrice.value)).toFixed(2), files }));
    if (items.some(item => !item.supplier || !item.material || !item.unit || Number(item.price) <= 0)) {
      error.textContent = "Enter a supplier, description, unit and positive price for each item.";
      return;
    }
    submit.disabled = true;
    try { await queueOfflinePurchase(project, date.value, items, prior?.id); }
    catch (problem) { error.textContent = problem.message; submit.disabled = false; return; }
    dialog.close();
    void onSaved();
  };
  dialog.showModal();
}
