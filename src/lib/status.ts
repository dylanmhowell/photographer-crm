const STATUS_STYLES: Record<string, string> = {
  lead: "bg-stone-200 text-stone-800",
  proposal: "bg-amber-100 text-amber-900",
  contract_signed: "bg-sky-100 text-sky-900",
  booked: "bg-teal-100 text-teal-900",
  completed: "bg-stone-800 text-stone-50",
  cancelled: "bg-rose-100 text-rose-900",
};

export function statusClass(status: string): string {
  return STATUS_STYLES[status] ?? "bg-stone-100 text-stone-700";
}

export function statusLabel(status: string): string {
  return status.replaceAll("_", " ");
}
