/** Schedule a native protocol start event without generating assistant content. */
export const meta = {
  apiVersion: 1,
  key: "first-token-optimization",
  name: { en: "First token optimization", zh: "首字优化" },
  description: {
    en: "Filter upstream placeholders and send a native start event early for streaming Chat Completions and Responses",
    zh: "过滤上游占位事件，并为流式 Chat Completions 和 Responses 提前发送协议开始事件",
  },
  version: "1.5.0",
  author: { name: "QuantumNous" },
  configSchema: {
    type: "object",
    properties: {
      responsesOutputItem: {
        type: "boolean",
        title: {
          en: "Responses early output item",
          zh: "Responses 输出项提前包",
          "zh-TW": "Responses 輸出項提前封包",
          fr: "Élément de sortie Responses anticipé",
          ja: "Responses 出力項目の先行送信",
          ru: "Ранний элемент вывода Responses",
          vi: "Mục đầu ra Responses gửi sớm",
        },
        description: {
          en: "Add a Responses message for start-event mode; space mode enables it automatically",
          zh: "开始事件模式下添加 Responses 消息项；空格模式会自动启用",
          "zh-TW": "開始事件模式下新增 Responses 訊息項；空格模式會自動啟用",
          fr: "Ajoute un message Responses au mode événement ; le mode espace l’active automatiquement",
          ja: "開始イベントモードで Responses メッセージを追加し、空白モードでは自動で有効化",
          ru: "Добавляет сообщение Responses для режима события; режим пробела включает его автоматически",
          vi: "Thêm mục Responses cho chế độ sự kiện; chế độ khoảng trắng tự bật mục này",
        },
        default: true,
      },
      firstTokenMode: {
        type: "string",
        title: {
          en: "Early output mode",
          zh: "提前输出方式",
          "zh-TW": "提前輸出方式",
          fr: "Mode de sortie anticipée",
          ja: "先行出力モード",
          ru: "Режим раннего вывода",
          vi: "Chế độ đầu ra sớm",
        },
        description: {
          en: "Send a visible assistant space before upstream output; clients that ignore whitespace may still wait for text",
          zh: "在上游正文前发送可见空格；忽略空白的客户端仍会等待正文",
          "zh-TW": "在上游正文前傳送可見空格；忽略空白的用戶端仍會等待正文",
          fr: "Envoyer un espace visible avant la sortie amont ; les clients qui ignorent les espaces peuvent attendre le texte",
          ja: "上流の出力前に可視空白を送り、空白を無視するクライアントは本文を待つ場合あり",
          ru: "Отправить видимый пробел до ответа upstream; клиенты, игнорирующие пробелы, могут ждать текст",
          vi: "Gửi khoảng trắng hiển thị trước nội dung upstream; ứng dụng bỏ qua khoảng trắng vẫn có thể chờ văn bản",
        },
        enum: ["start_event", "space_token"],
        enumTitles: [
          { en: "Start event only", zh: "仅发送开始事件", "zh-TW": "僅傳送開始事件", fr: "Événement de début uniquement", ja: "開始イベントのみ", ru: "Только событие начала", vi: "Chỉ gửi sự kiện bắt đầu" },
          { en: "Send a space as first output", zh: "先发送一个空格", "zh-TW": "先傳送一個空格", fr: "Envoyer un espace en premier", ja: "最初に空白を送信", ru: "Сначала отправить пробел", vi: "Gửi khoảng trắng trước" },
        ],
        default: "start_event",
      },
      multiHopCompatibility: {
        type: "boolean",
        title: {
          en: "Multi-hop forwarding compatibility",
          zh: "多级转发兼容",
          "zh-TW": "多級轉發相容",
          fr: "Compatibilité des relais successifs",
          ja: "多段転送の互換性",
          ru: "Совместимость цепочки прокси",
          vi: "Tương thích chuyển tiếp nhiều tầng",
        },
        description: {
          en: "Complete the synthetic item early to trigger downstream forwarding; may limit sub2api retries",
          zh: "提前结束合成消息项以触发下游转发，可能限制 sub2api 自动重试",
          "zh-TW": "提前結束合成訊息項以觸發下游轉發，可能限制 sub2api 自動重試",
          fr: "Terminer tôt le message synthétique pour déclencher le transfert ; peut limiter les relances sub2api",
          ja: "合成メッセージを早期に完了して下流へ転送し、sub2api の自動再試行を制限する場合あり",
          ru: "Раннее завершение синтетического сообщения запускает передачу дальше и может ограничить повторы sub2api",
          vi: "Hoàn tất sớm tin nhắn tổng hợp để chuyển tiếp xuống dưới, có thể hạn chế sub2api tự thử lại",
        },
        default: true,
      },
    },
  },
};

/** Send the native stream start early and optionally add a separate space placeholder. */
export function egress(ctx, req) {
  if (
    !req.body ||
    req.body.stream === false ||
    ctx.format === "task" ||
    !["/v1/chat/completions", "/v1/responses", "/pg/chat/completions"].includes(ctx.path)
  ) {
    return { action: "continue" };
  }
  // ctx.format describes the converted upstream body. Gemini has no stream
  // member; the host checks whether the client uses a supported HTTP stream.
  const config = ctx.config || {};
  const spaceToken = config.firstTokenMode === "space_token";
  const outputItem = spaceToken || config.responsesOutputItem !== false;
  const effect = {
    type: "stream.start",
    timing: "before_upstream",
    outputItem,
    completeOutputItem: outputItem && config.multiHopCompatibility !== false,
    spaceToken,
    filterUpstreamPlaceholders: true,
  };
  return { action: "continue", effects: [effect] };
}
