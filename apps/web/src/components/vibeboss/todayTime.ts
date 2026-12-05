const two = (value: number) => String(value).padStart(2, "0");

/** Local "12-05 10:47", the same in every language. */
export const todayStamp = (iso: string) => {
  const at = new Date(iso);
  return `${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};
