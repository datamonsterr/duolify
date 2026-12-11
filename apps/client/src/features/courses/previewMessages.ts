import {
  registerMessages,
  type Message,
} from "../design/localization/messages";

export const coursePreviewEn = {
  "preview.quote_unavailable":
    "Quote unavailable. Your brief is kept; connect and retry.",
  "preview.preparing": "Preparing preview… Your brief is kept.",
  "preview.invalid": "Invalid preview. Your brief is kept.",
  "preview.unavailable":
    "Preview unavailable. Your brief is kept; retry with a fresh quote.",
  "preview.ready": "Ready to preview?",
  "preview.quote_terms": "Up to {count} credits · Original terms {version}",
  "preview.eligible_balance": {
    one: "Balance for this preview {before} → {count} credit",
    other: "Balance for this preview {before} → {count} credits",
  },
  "preview.purchased_required":
    "Purchased credits required. Daily free credits cannot pay for previews.",
  "preview.brief_saved":
    "Your brief stays saved. Preview won't make a course or join you.",
  "preview.expires": "Expires {date}",
  "preview.expired": "Quote expired. Review a fresh quote before continuing.",
  "preview.confirm": "Confirm & preview · {count}",
  "preview.renew": "Renew preview quote",
  "preview.review_cost": "Review preview cost",
  "preview.credits": "Get credits — your brief is kept",
  "preview.back_brief": "Back to brief",
  "preview.personalized": "Personalized preview",
  "preview.sample_badge": "Sample · No course has been created",
  "preview.course_title": "Course preview",
  "preview.sample_description":
    "These examples show the approach. Lesson content is prepared one lesson at a time.",
  "preview.sample_frame": "Preview sample {index}",
  "preview.sample_progress": "Sample {index} of {count} ·",
  "preview.sample_playback":
    "Starts paused. If playback fails, you can still read the text above.",
  "preview.sample_play": "Play sample",
  "preview.sample_pause": "Pause sample",
  "preview.sample_previous": "Previous sample",
  "preview.sample_next": "Next sample",
  "preview.regenerate_cost": "Regenerate preview — review fresh cost",
  "preview.discard": "Discard preview",
} satisfies Record<string, Message>;

export const coursePreviewAr: Record<keyof typeof coursePreviewEn, Message> = {
  "preview.quote_unavailable":
    "السعر غير متاح. موجزك محفوظ؛ اتصل بالإنترنت وحاول مجددًا.",
  "preview.preparing": "جارٍ إعداد المعاينة… موجزك محفوظ.",
  "preview.invalid": "المعاينة غير صالحة. موجزك محفوظ.",
  "preview.unavailable":
    "المعاينة غير متاحة. موجزك محفوظ؛ راجع سعرًا جديدًا وحاول مجددًا.",
  "preview.ready": "هل أنت مستعد لمعاينة الدورة؟",
  "preview.quote_terms": "حتى {count} رصيدًا · الشروط الأصلية {version}",
  "preview.eligible_balance": {
    zero: "الرصيد المؤهل من {before} إلى {count} رصيد",
    one: "الرصيد المؤهل من {before} إلى {count} رصيد",
    two: "الرصيد المؤهل من {before} إلى {count} رصيدين",
    few: "الرصيد المؤهل من {before} إلى {count} أرصدة",
    many: "الرصيد المؤهل من {before} إلى {count} رصيدًا",
    other: "الرصيد المؤهل من {before} إلى {count} رصيد",
  },
  "preview.purchased_required":
    "تتطلب المعاينة أرصدة مشتراة. لا يمكن استخدام الأرصدة اليومية المجانية للمعاينة.",
  "preview.brief_saved":
    "يبقى موجزك محفوظًا. لا تنشئ المعاينة دورة ولا تسجّلك فيها.",
  "preview.expires": "ينتهي {date}",
  "preview.expired": "انتهت صلاحية السعر. راجع سعرًا جديدًا قبل المتابعة.",
  "preview.confirm": "أكّد وأنشئ المعاينة · {count}",
  "preview.renew": "جدّد سعر المعاينة",
  "preview.review_cost": "راجع تكلفة المعاينة",
  "preview.credits": "احصل على أرصدة — موجزك محفوظ",
  "preview.back_brief": "العودة إلى الموجز",
  "preview.personalized": "معاينة مخصصة",
  "preview.sample_badge": "نموذج · لم تُنشأ أي دورة",
  "preview.course_title": "معاينة الدورة",
  "preview.sample_description":
    "توضح هذه النماذج طريقة التعلّم. يُعدّ محتوى الدروس درسًا تلو الآخر.",
  "preview.sample_frame": "نموذج المعاينة {index}",
  "preview.sample_progress": "النموذج {index} من {count} ·",
  "preview.sample_playback":
    "يبدأ النموذج متوقفًا. إذا تعذّر تشغيله، يمكنك قراءة النص أعلاه.",
  "preview.sample_play": "تشغيل النموذج",
  "preview.sample_pause": "إيقاف النموذج مؤقتًا",
  "preview.sample_previous": "النموذج السابق",
  "preview.sample_next": "النموذج التالي",
  "preview.regenerate_cost": "إعادة إنشاء المعاينة · راجع التكلفة الجديدة",
  "preview.discard": "تجاهل المعاينة",
};

registerMessages(coursePreviewEn, coursePreviewAr);
