import type { Locale } from "@/i18n/config";

type TextItem = { title: string; description: string };
type StatItem = { label: string; value: string };
type PersonItem = { name: string; role: string; bio: string };
type FaqItem = { q: string; a: string };
type FaqCategory = { id: string; title: string; questions: FaqItem[] };

type AboutCopy = {
  badge: string;
  values: TextItem[];
  stats: StatItem[];
  story: string[];
  team: PersonItem[];
  whyTitle: string;
  features: TextItem[];
  ctaTitle: string;
  ctaDescription: string;
  browseDeals: string;
  signUp: string;
  contactHeading: string;
  contactDescription: string;
};

type ContactCopy = {
  form: {
    name: string;
    email: string;
    subject: string;
    message: string;
    submit: string;
    sending: string;
    responseTime: string;
  };
  emailLabel: string;
  phoneLabel: string;
  addressLabel: string;
  address: string;
  departmentsTitle: string;
  departments: TextItem[];
  faqTitle: string;
  faqDescription: string;
  faqButton: string;
};

type FaqCopy = {
  categoriesAria: string;
  categories: FaqCategory[];
};

export const ABOUT_COPY: Record<Locale, AboutCopy> = {
  en: {
    badge: "About ZORINO",
    values: [
      {
        title: "Mission",
        description:
          "Empower shoppers worldwide with tools to make informed decisions and save on every purchase.",
      },
      {
        title: "Vision",
        description:
          "Become the world's most trusted platform for deal discovery, price comparison, and smart shopping.",
      },
      {
        title: "Values",
        description:
          "Transparency, user privacy, and real value — your trust is our greatest asset.",
      },
    ],
    stats: [
      { label: "Providers Connected", value: "4" },
      { label: "Live Deal Sources", value: "Real-time" },
      { label: "Platform Status", value: "Production" },
      { label: "Mission", value: "Transparency" },
    ],
    story: [
      "ZORINO was founded to solve a simple problem: finding the best price shouldn't take hours. We aggregate deals from trusted partner stores, compare prices with AI, and deliver personalized recommendations so you save time and money.",
      "Today, shoppers use ZORINO for deal discovery, coupons, and price tracking — and we're just getting started.",
    ],
    team: [
      {
        name: "George Abdelnour Wahba",
        role: "Operator",
        bio: "Individually operating the ZORINO platform from Cairo, Egypt.",
      },
    ],
    whyTitle: "Why Choose ZORINO?",
    features: [
      { title: "Trusted Platform", description: "Verified deals from reputable partner stores" },
      { title: "Real-Time Updates", description: "Instant alerts when prices drop or new deals appear" },
      { title: "Global Coverage", description: "Deals from stores in 150+ countries" },
      { title: "Community Driven", description: "Ratings and insights from real shoppers" },
      { title: "Best Price Focus", description: "Comparison across marketplaces" },
      { title: "Privacy First", description: "Enterprise-grade security for your data" },
    ],
    ctaTitle: "Ready to Start Saving?",
    ctaDescription:
      "Join smart shoppers saving with ZORINO. Browse deals, set price alerts, and never overpay again.",
    browseDeals: "Browse Deals",
    signUp: "Sign Up Free",
    contactHeading: "Want to learn more?",
    contactDescription: "Reach out for press, partnerships, or general inquiries.",
  },
  ar: {
    badge: "عن زورينو",
    values: [
      {
        title: "رسالتنا",
        description: "تمكين المتسوقين حول العالم من أدوات تساعدهم على اتخاذ قرارات مدروسة والتوفير مع كل عملية شراء.",
      },
      {
        title: "رؤيتنا",
        description: "أن نكون المنصة الأكثر ثقة لاكتشاف العروض ومقارنة الأسعار والتسوق الذكي.",
      },
      {
        title: "قيمنا",
        description: "الشفافية وخصوصية المستخدم والقيمة الحقيقية — ثقتك هي أعظم أصولنا.",
      },
    ],
    stats: [
      { label: "مزودون متصلون", value: "4" },
      { label: "مصادر عروض مباشرة", value: "في الوقت الفعلي" },
      { label: "حالة المنصة", value: "تشغيل فعلي" },
      { label: "الرسالة", value: "الشفافية" },
    ],
    story: [
      "تأسس زورينو لحل مشكلة بسيطة: لا ينبغي أن يستغرق العثور على أفضل سعر ساعات. نجمع العروض من المتاجر الشريكة الموثوقة، ونقارن الأسعار بالذكاء الاصطناعي، ونقدم توصيات مخصصة لتوفر الوقت والمال.",
      "اليوم، يستخدم المتسوقون زورينو لاكتشاف العروض والكوبونات وتتبع الأسعار — وما زلنا في البداية.",
    ],
    team: [
      {
        name: "جورج عبد النور وهبة",
        role: "المشغل",
        bio: "يدير منصة زورينو بشكل فردي من القاهرة، مصر.",
      },
    ],
    whyTitle: "لماذا تختار زورينو؟",
    features: [
      { title: "منصة موثوقة", description: "عروض موثقة من متاجر شريكة موثوقة" },
      { title: "تحديثات لحظية", description: "تنبيهات فورية عند انخفاض الأسعار أو ظهور عروض جديدة" },
      { title: "تغطية عالمية", description: "عروض من متاجر في أكثر من 150 دولة" },
      { title: "مدفوعة بالمجتمع", description: "تقييمات ورؤى من متسوقين حقيقيين" },
      { title: "التركيز على أفضل سعر", description: "مقارنة عبر الأسواق المختلفة" },
      { title: "الخصوصية أولًا", description: "أمان بمستوى المؤسسات لبياناتك" },
    ],
    ctaTitle: "جاهز للبدء في التوفير؟",
    ctaDescription: "انضم إلى متسوقين أذكياء يوفرون مع زورينو. تصفح العروض، وفعّل تنبيهات الأسعار، ولا تدفع أكثر من اللازم مرة أخرى.",
    browseDeals: "تصفح العروض",
    signUp: "سجل مجانًا",
    contactHeading: "هل تريد معرفة المزيد؟",
    contactDescription: "تواصل معنا للصحافة أو الشراكات أو الاستفسارات العامة.",
  },
};

export const CONTACT_COPY: Record<Locale, ContactCopy> = {
  en: {
    form: {
      name: "Name",
      email: "Email",
      subject: "Subject",
      message: "Message",
      submit: "Send Message",
      sending: "Sending...",
      responseTime: "We'll respond within 24 hours.",
    },
    emailLabel: "Email",
    phoneLabel: "Phone",
    addressLabel: "Address",
    address: "78 El Montazah Street, Nozha, Cairo, Egypt",
    departmentsTitle: "Department Contacts",
    departments: [
      { title: "General Inquiries", description: "Platform features and services" },
      { title: "Technical Support", description: "Account issues and bug reports" },
      { title: "Partnerships", description: "Affiliate and business collaborations" },
    ],
    faqTitle: "Check our FAQ first",
    faqDescription: "Many common questions are answered in our help center.",
    faqButton: "Visit FAQ",
  },
  ar: {
    form: {
      name: "الاسم",
      email: "البريد الإلكتروني",
      subject: "الموضوع",
      message: "الرسالة",
      submit: "إرسال الرسالة",
      sending: "جارٍ الإرسال...",
      responseTime: "سنرد خلال 24 ساعة.",
    },
    emailLabel: "البريد الإلكتروني",
    phoneLabel: "الهاتف",
    addressLabel: "العنوان",
    address: "78 شارع المنصورة، النزهة، القاهرة، مصر",
    departmentsTitle: "جهات التواصل حسب القسم",
    departments: [
      { title: "الاستفسارات العامة", description: "ميزات المنصة وخدماتها" },
      { title: "الدعم التقني", description: "مشكلات الحساب والإبلاغ عن الأخطاء" },
      { title: "الشراكات", description: "التعاون في العمولة والأعمال" },
    ],
    faqTitle: "راجع الأسئلة الشائعة أولًا",
    faqDescription: "إجابات كثيرة عن الأسئلة الشائعة متوفرة في مركز المساعدة.",
    faqButton: "زيارة الأسئلة الشائعة",
  },
};

export const FAQ_COPY: Record<Locale, FaqCopy> = {
  en: {
    categoriesAria: "FAQ categories",
    categories: [
      {
        id: "general",
        title: "General",
        questions: [
          {
            q: "What is ZORINO?",
            a: "ZORINO is an AI-powered deal discovery and price comparison platform that helps you find the best prices across thousands of online stores.",
          },
          {
            q: "Is ZORINO free?",
            a: "Yes. ZORINO is free for shoppers. We earn affiliate commissions from partner stores when you purchase through our links — at no extra cost to you.",
          },
          {
            q: "How does ZORINO make money?",
            a: "We earn small affiliate commissions when you buy from partner retailers through our tracked links. This supports our free platform.",
          },
        ],
      },
      {
        id: "account",
        title: "Account",
        questions: [
          {
            q: "How do I create an account?",
            a: "Click Register in the header or sign up with Google. An account unlocks wishlists, price alerts, and personalized recommendations.",
          },
          {
            q: "Can I browse without an account?",
            a: "Yes. You can search deals and compare prices without signing in. An account adds saved lists and alerts.",
          },
          {
            q: "How do I reset my password?",
            a: "Use Forgot Password on the login page. We'll email you a secure reset link.",
          },
        ],
      },
      {
        id: "deals",
        title: "Deals & Coupons",
        questions: [
          {
            q: "How do I find the best deals?",
            a: "Search products, browse categories, or visit our Deals and Coupons pages. Set price alerts for automatic notifications.",
          },
          {
            q: "How do coupon codes work?",
            a: "Copy a code from our Coupons page and apply it at the retailer's checkout. Check each coupon's terms before use.",
          },
          {
            q: "Are deals verified?",
            a: "We verify listings before publication and remove expired or invalid offers regularly.",
          },
        ],
      },
      {
        id: "payments",
        title: "Payments",
        questions: [
          {
            q: "Do I pay through ZORINO?",
            a: "No. All purchases are completed on the retailer's website. ZORINO does not process payments.",
          },
          {
            q: "Is my payment information safe?",
            a: "Yes. We never see or store payment details — retailers handle transactions directly.",
          },
          {
            q: "What payment methods are accepted?",
            a: "Payment options vary by retailer (cards, PayPal, Apple Pay, etc.). Check the store's checkout page.",
          },
        ],
      },
      {
        id: "shipping",
        title: "Shipping",
        questions: [
          {
            q: "Who handles shipping?",
            a: "The retailer you purchase from handles all shipping and delivery.",
          },
          {
            q: "How do I track my order?",
            a: "Use the tracking information in your order confirmation email from the retailer.",
          },
          {
            q: "How do returns work?",
            a: "Contact the retailer's customer service per their return policy.",
          },
        ],
      },
      {
        id: "technical",
        title: "Technical",
        questions: [
          {
            q: "How do price alerts work?",
            a: "Set a target price on any product. We'll notify you when the price drops below your threshold.",
          },
          {
            q: "How does Compare work?",
            a: "Add products to compare side-by-side across stores for price, ratings, and availability.",
          },
          {
            q: "Is my data secure?",
            a: "We use encryption and industry-standard security. See our Privacy Policy for details.",
          },
        ],
      },
    ],
  },
  ar: {
    categoriesAria: "فئات الأسئلة الشائعة",
    categories: [
      {
        id: "general",
        title: "عام",
        questions: [
          {
            q: "ما هو زورينو؟",
            a: "زورينو منصة لاكتشاف العروض ومقارنة الأسعار تعمل بالذكاء الاصطناعي، وتساعدك على إيجاد أفضل الأسعار في آلاف المتاجر الإلكترونية.",
          },
          {
            q: "هل استخدام زورينو مجاني؟",
            a: "نعم، زورينو مجاني للمتسوقين. نحصل على عمولات من المتاجر الشريكة عند إتمامك عملية شراء عبر روابطنا، دون أي تكلفة إضافية عليك.",
          },
          {
            q: "كيف يحقق زورينو الربح؟",
            a: "نحصل على عمولات بسيطة عند شرائك من المتاجر الشريكة عبر روابط التتبع لدينا، وهذا يدعم منصتنا المجانية.",
          },
        ],
      },
      {
        id: "account",
        title: "الحساب",
        questions: [
          {
            q: "كيف أنشئ حسابًا؟",
            a: "انقر على «تسجيل» في أعلى الصفحة أو سجّل عبر Google. يتيح لك الحساب قوائم الرغبات وتنبيهات الأسعار والتوصيات المخصصة.",
          },
          {
            q: "هل يمكنني التصفح دون حساب؟",
            a: "نعم. يمكنك البحث عن العروض ومقارنة الأسعار دون تسجيل الدخول. يضيف الحساب القوائم المحفوظة والتنبيهات.",
          },
          {
            q: "كيف أعيد تعيين كلمة المرور؟",
            a: "استخدم «نسيت كلمة المرور» في صفحة الدخول، وسنرسل إليك رابط إعادة تعيين آمنًا.",
          },
        ],
      },
      {
        id: "deals",
        title: "العروض والكوبونات",
        questions: [
          {
            q: "كيف أجد أفضل العروض؟",
            a: "ابحث عن المنتجات، أو تصفح الفئات، أو زر صفحتي العروض والكوبونات. وفعّل تنبيهات الأسعار للحصول على إشعارات تلقائية.",
          },
          {
            q: "كيف تعمل أكواد الكوبون؟",
            a: "انسخ الكود من صفحة الكوبونات وطبّقه عند إتمام الشراء على موقع المتجر. راجع شروط كل كوبون قبل استخدامه.",
          },
          {
            q: "هل العروض موثقة؟",
            a: "نتحقق من القوائم قبل نشرها، ونزيل العروض المنتهية أو غير الصالحة بانتظام.",
          },
        ],
      },
      {
        id: "payments",
        title: "المدفوعات",
        questions: [
          {
            q: "هل أدفع عبر زورينو؟",
            a: "لا. تتم جميع المشتريات على موقع المتجر، ولا يعالج زورينو المدفوعات.",
          },
          {
            q: "هل بيانات الدفع الخاصة بي آمنة؟",
            a: "نعم. لا نرى بيانات الدفع أو نخزنها — يتولى المتجر المعاملات مباشرةً.",
          },
          {
            q: "ما وسائل الدفع المقبولة؟",
            a: "تختلف الوسائل حسب المتجر (بطاقات، PayPal، Apple Pay، إلخ). راجع صفحة الدفع في المتجر.",
          },
        ],
      },
      {
        id: "shipping",
        title: "الشحن",
        questions: [
          {
            q: "من يتولى الشحن؟",
            a: "يتولى المتجر الذي تشتري منه جميع أعمال الشحن والتوصيل.",
          },
          {
            q: "كيف أتتبع طلبي؟",
            a: "استخدم معلومات التتبع الواردة في رسالة تأكيد الطلب من المتجر.",
          },
          {
            q: "كيف تعمل المرتجعات؟",
            a: "تواصل مع خدمة عملاء المتجر وفقًا لسياسة الإرجاع الخاصة به.",
          },
        ],
      },
      {
        id: "technical",
        title: "تقني",
        questions: [
          {
            q: "كيف تعمل تنبيهات الأسعار؟",
            a: "حدد سعرًا مستهدفًا لأي منتج، وسنخطرك عند انخفاض السعر دون الحد الذي تحدده.",
          },
          {
            q: "كيف تعمل ميزة المقارنة؟",
            a: "أضف منتجات للمقارنة جنبًا إلى جنب عبر المتاجر من حيث السعر والتقييم والتوفر.",
          },
          {
            q: "هل بياناتي آمنة؟",
            a: "نستخدم التشفير ومعايير الأمان الصناعية. راجع سياسة الخصوصية لمزيد من التفاصيل.",
          },
        ],
      },
    ],
  },
};
