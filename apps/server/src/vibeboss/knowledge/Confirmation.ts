const normalizeReply = (text: string) => text.replace(/[\s，、。,.！!]+/gu, "").toLowerCase();
export const briefConfirmation = (text: string) =>
  /^(?:对的?|是的?|没错|正确|同意|确认|通过|可以|ok|好的?)?(?:就?按这(?:个|样)(?:来|办|做)?|就是这个(?:原因)?|就这样|对的?|没错|是的?|正确|同意|确认|通过|可以|ok|好的?)$/u.test(
    normalizeReply(text),
  );
export const notConfirmation = (text: string) =>
  /^(?:继续|继续吧|继续说|好吧|好的?继续|收到|懂了|明白了|知道了|谢谢|好的?)$/u.test(
    normalizeReply(text),
  );
