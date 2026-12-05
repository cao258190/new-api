/** Schedule a native protocol start event without generating assistant content. */
export const meta = {
  apiVersion: 1,
  key: "first-token-optimization",
  name: { en: "First token optimization", zh: "首字优化" },
  description: {
    en: "Send a native start event early for streaming Chat Completions and Responses",
    zh: "为流式 Chat Completions 和 Responses 提前发送协议开始事件",
  },
  version: "1.4.0",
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
      timing: {
        type: "string",
        title: { en: "Start event timing", zh: "开始事件发送时机" },
        description: {
          en: "After connection means after receiving successful upstream HTTP headers",
          zh: "连接成功指已收到上游成功的 HTTP 响应头",
        },
        enum: ["before_upstream", "after_connect"],
        enumTitles: [
          { en: "Before requesting upstream", zh: "请求上游前" },
          { en: "After upstream connection succeeds", zh: "上游连接建立成功后" },
        ],
        default: "after_connect",
      },
      delayMinSeconds: {
        type: "number",
        title: {
          en: "Minimum start delay",
          zh: "提前包最小延迟",
          "zh-TW": "提前封包最短延遲",
          fr: "Délai minimal du début",
          ja: "開始イベントの最小待機時間",
          ru: "Минимальная задержка начала",
          vi: "Độ trễ bắt đầu tối thiểu",
        },
        description: {
          en: "Send upstream immediately and skip the start event if upstream data arrives first",
          zh: "立即请求上游，上游数据先到则跳过提前包",
          "zh-TW": "立即請求上游，上游資料先到則略過提前封包",
          fr: "Appel amont immédiat, sans événement anticipé si les données arrivent avant",
          ja: "上流へ即座にリクエストし、先にデータが届いた場合は開始イベントを省略",
          ru: "Запрос отправляется сразу; при раннем ответе событие начала пропускается",
          vi: "Gửi yêu cầu ngay, bỏ qua sự kiện bắt đầu nếu dữ liệu đến trước",
        },
        unit: "second",
        minimum: 0,
        maximum: 60,
        default: 1,
        visibleWhen: { timing: "before_upstream" },
      },
      delayMaxSeconds: {
        type: "number",
        title: {
          en: "Maximum start delay",
          zh: "提前包最大延迟",
          "zh-TW": "提前封包最長延遲",
          fr: "Délai maximal du début",
          ja: "開始イベントの最大待機時間",
          ru: "Максимальная задержка начала",
          vi: "Độ trễ bắt đầu tối đa",
        },
        description: {
          en: "Choose a random delay within the interval; equal bounds give a fixed delay",
          zh: "在区间内随机延迟，上下限相同则为固定延迟",
          "zh-TW": "在區間內隨機延遲，上下限相同則為固定延遲",
          fr: "Délai aléatoire dans cet intervalle, fixe si les bornes sont égales",
          ja: "範囲内でランダムに待機し、上下限が同じ場合は固定時間",
          ru: "Случайная задержка в интервале; равные границы задают фиксированную задержку",
          vi: "Chọn ngẫu nhiên trong khoảng; hai giới hạn bằng nhau tạo độ trễ cố định",
        },
        unit: "second",
        minimum: 0,
        maximum: 60,
        default: 2,
        visibleWhen: { timing: "before_upstream" },
      },
    },
  },
};

/** Reject reversed delay bounds when an instance is saved. */
export function validateConfig(config) {
  if (config.delayMinSeconds > config.delayMaxSeconds) {
    throw new Error("Minimum start delay must not exceed maximum start delay");
  }
}

/** Queue the native start and optional empty item completion without adding text. */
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
    timing: config.timing || "after_connect",
    outputItem,
    completeOutputItem: outputItem && config.multiHopCompatibility !== false,
    spaceToken,
  };
  if (effect.timing === "before_upstream") {
    const minMs = Math.ceil((config.delayMinSeconds ?? 1) * 1000);
    const maxMs = Math.max(minMs, Math.floor((config.delayMaxSeconds ?? 2) * 1000));
    effect.delayMs = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  }
  return { action: "continue", effects: [effect] };
}
