// Synthetic chapter for the local viewer and ArkUI previews only.
const line = (type, text, attrs) => ({ type, ...(attrs ? { attrs } : {}),
  content: [{ type: 'text', text }] });
const p = text => line('paragraph', text);
const heading = text => line('heading', text, { level: 2 });
export const reading = {
  title: '间隔效应与长期记忆', topic: '认知科学', updated: '2026年12月29日', size: 16, roomy: false,
};
export const article = {
  type: 'doc',
  content: [
    p('合上书，试着说出刚才读到的三个要点。再过一天，先不翻书，你还记得多少？'),
    heading('为什么要隔一段时间'),
    p('连续阅读时，上一遍留下的印象还很清晰。我们很容易把眼前的熟悉感，当成下次也能想起来的把握。'),
    { type: 'blockquote', content: [p('把复习分散到几天里，给自己几次从记忆中找回答案的机会。')] },
    heading('用一周做个小实验'),
    p('第一天，读完一小节，写下一个能检验理解的问题。尽量让问题具体，等过几天再看，仍然知道自己要回答什么。'),
    p('第三天，不看原文，试着把答案讲给另一位同学。记下卡住的地方，回到书中核对，再换一种说法。'),
    p('第七天，把这周学到的概念放进一个新的例子里。能在不同的情境下用出来，理解就更扎实了。'),
    heading('下一次复习安排在什么时候'),
    p('完全想不起来时，把下一次复习提前一点。若连续几次都能轻松作答，可以再拉长间隔。'),
    p('试着记下自己想起答案前用了多久。停顿、犹豫和需要的提示，都能帮你判断下次该复习什么。'),
  ],
};
