// KR-2 checkpoint interaction cards. Card prompts and answers are Lesson data, never message keys.
export const interactionEn = {
  "interaction.guess_first.title": "Guess first",
  "interaction.explain_why.title": "Explain why",
  "interaction.free_recall.title": "Free recall",
  "interaction.skip": "Skip",
  "interaction.continue": "Continue",
  "interaction.submit": "Check my answer",
  "interaction.answer_label": "Your answer",
  "interaction.checking": "Checking your answer…",
  "interaction.guess_right": "Good guess. Let's see why.",
  "interaction.guess_wrong": "Let's find out",
  "interaction.no_score": "Guesses never change your score or Credits.",
  "interaction.coverage": "You covered {covered} of {total} key ideas.",
  "interaction.idea.present": "Covered",
  "interaction.idea.partial": "Partly covered",
  "interaction.idea.absent": "Not yet",
  "interaction.misconception":
    "Part of your answer mixes something up. Compare it with the model answer.",
  "interaction.model_answer": "Model answer",
  "interaction.self_check":
    "Check yourself: tick each key idea your answer covers.",
  "interaction.self_check_offline":
    "You're offline, so check yourself: tick each key idea your answer covers.",
  "interaction.self_check_limit":
    "Answer checks are used up for now, so check yourself: tick each key idea your answer covers.",
  "interaction.done": "Done",
} as const;

export const interactionAr: Record<keyof typeof interactionEn, string> = {
  "interaction.guess_first.title": "خمّن أولًا",
  "interaction.explain_why.title": "اشرح السبب",
  "interaction.free_recall.title": "استرجاع حر",
  "interaction.skip": "تخطٍّ",
  "interaction.continue": "متابعة",
  "interaction.submit": "تحقق من إجابتي",
  "interaction.answer_label": "إجابتك",
  "interaction.checking": "جارٍ التحقق من إجابتك…",
  "interaction.guess_right": "تخمين جيد. لنرَ السبب.",
  "interaction.guess_wrong": "لنكتشف ذلك",
  "interaction.no_score": "التخمينات لا تغيّر نتيجتك أو رصيدك أبدًا.",
  "interaction.coverage": "غطّيت {covered} من {total} من الأفكار الرئيسية.",
  "interaction.idea.present": "مُغطّاة",
  "interaction.idea.partial": "مُغطّاة جزئيًا",
  "interaction.idea.absent": "ليس بعد",
  "interaction.misconception":
    "جزء من إجابتك فيه خلط. قارنها بالإجابة النموذجية.",
  "interaction.model_answer": "الإجابة النموذجية",
  "interaction.self_check":
    "تحقق بنفسك: ضع علامة على كل فكرة رئيسية تغطيها إجابتك.",
  "interaction.self_check_offline":
    "أنت غير متصل، لذا تحقق بنفسك: ضع علامة على كل فكرة رئيسية تغطيها إجابتك.",
  "interaction.self_check_limit":
    "نفدت عمليات التحقق حاليًا، لذا تحقق بنفسك: ضع علامة على كل فكرة رئيسية تغطيها إجابتك.",
  "interaction.done": "تم",
};
