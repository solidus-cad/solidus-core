// Generated from the ribbons of the official modules (texts and icons only): do not edit.
import type { I18nText } from "@solidus-cad/sdk";

export interface PreviewGroup {
  label: I18nText;
  /** Label and SVG body (24 × 24, stroked) of each button. */
  buttons: { label: I18nText; icon: string }[];
}

/** Ribbon of each announced workbench, by the id of its "Coming soon" tab. */
export const SOON_PREVIEWS: Record<string, PreviewGroup[]> = {
  cam: [
    {
      label: { fr: "Programme", en: "Program", de: "Programm", es: "Programa", it: "Programma", pt: "Programa", pl: "Program", ru: "Программа", cs: "Program", tr: "Program", zh: "程序", "zh-TW": "程式", ja: "プログラム", ko: "프로그램", ar: "برنامج" },
      buttons: [
        { label: { fr: "Nouveau programme", en: "New program", de: "Neues Programm", es: "Nuevo programa", it: "Nuovo programma", pt: "Novo programa", pl: "Nowy program", ru: "Новая программа", cs: "Nový program", tr: "Yeni program", zh: "新建程序", "zh-TW": "新增程式", ja: "新しいプログラム", ko: "새 프로그램", ar: "برنامج جديد" }, icon: "<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M14 3v5h5M12 11v6M9 14h6\"/>" },
        { label: { fr: "Enregistrer", en: "Save", de: "Speichern", es: "Guardar", it: "Salva", pt: "Salvar", pl: "Zapisz", ru: "Сохранить", cs: "Uložit", tr: "Kaydet", zh: "保存", "zh-TW": "儲存", ja: "保存", ko: "저장", ar: "حفظ" }, icon: "<path d=\"M5 3h11l3 3v15H5z\"/><path d=\"M8 3v6h8V3M8 21v-7h8v7\"/>" },
      ],
    },
    {
      label: { fr: "Machine", en: "Machine", de: "Maschine", es: "Máquina", it: "Macchina", pt: "Máquina", pl: "Maszyna", ru: "Станок", cs: "Stroj", tr: "Makine", zh: "机床", "zh-TW": "工具機", ja: "マシン", ko: "머신", ar: "آلة" },
      buttons: [
        { label: { fr: "Catalogue machines", en: "Machine catalog", de: "Maschinenkatalog", es: "Catálogo de máquinas", it: "Catalogo macchine", pt: "Catálogo de máquinas", pl: "Katalog maszyn", ru: "Каталог станков", cs: "Katalog strojů", tr: "Makine kataloğu", zh: "机床目录", "zh-TW": "工具機目錄", ja: "マシンカタログ", ko: "머신 카탈로그", ar: "كتالوج الآلات" }, icon: "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M3 9h18M8 13h8M8 16h5\"/>" },
        { label: { fr: "Modifier la machine", en: "Edit machine", de: "Maschine bearbeiten", es: "Modificar la máquina", it: "Modifica macchina", pt: "Editar a máquina", pl: "Edytuj maszynę", ru: "Изменить станок", cs: "Upravit stroj", tr: "Makineyi düzenle", zh: "编辑机床", "zh-TW": "編輯工具機", ja: "マシンを編集", ko: "머신 편집", ar: "تحرير الآلة" }, icon: "<path d=\"M3 20h18M5 20V9h5v11M10 13h9v7\"/><path d=\"M14 13V4h3v9\"/><path d=\"M7 9V6\"/>" },
        { label: { fr: "Publier la machine", en: "Publish machine", de: "Maschine veröffentlichen", es: "Publicar la máquina", it: "Pubblica la macchina", pt: "Publicar a máquina", pl: "Opublikuj maszynę", ru: "Опубликовать станок", cs: "Publikovat stroj", tr: "Makineyi yayımla", zh: "发布机床", "zh-TW": "發布工具機", ja: "マシンを公開", ko: "머신 게시", ar: "نشر الآلة" }, icon: "<path d=\"M12 16V4M7 9l5-5 5 5\"/><path d=\"M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4\"/>" },
      ],
    },
    {
      label: { fr: "Phase", en: "Setup", de: "Aufspannung", es: "Fase", it: "Fase", pt: "Fase", pl: "Posadowienie", ru: "Установка", cs: "Operace", tr: "Operasyon", zh: "工序", "zh-TW": "加工階段", ja: "セットアップ", ko: "세팅", ar: "مرحلة" },
      buttons: [
        { label: { fr: "Nouvelle phase", en: "New setup", de: "Neue Aufspannung", es: "Nueva fase", it: "Nuova fase", pt: "Nova fase", pl: "Nowe posadowienie", ru: "Новая установка", cs: "Nová operace", tr: "Yeni operasyon", zh: "新建工序", "zh-TW": "新增加工階段", ja: "新しいセットアップ", ko: "새 세팅", ar: "مرحلة جديدة" }, icon: "<rect x=\"4\" y=\"9\" width=\"16\" height=\"10\" rx=\"1\"/><path d=\"M8 9V5h8v4M12 12v4M10 14h4\"/>" },
        { label: { fr: "Supprimer la phase", en: "Delete setup", de: "Aufspannung löschen", es: "Eliminar la fase", it: "Elimina la fase", pt: "Excluir a fase", pl: "Usuń posadowienie", ru: "Удалить установку", cs: "Odstranit operaci", tr: "Operasyonu sil", zh: "删除工序", "zh-TW": "刪除加工階段", ja: "セットアップを削除", ko: "세팅 삭제", ar: "حذف المرحلة" }, icon: "<path d=\"M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13\"/>" },
      ],
    },
    {
      label: { fr: "Opérations", en: "Operations", de: "Operationen", es: "Operaciones", it: "Operazioni", pt: "Operações", pl: "Operacje", ru: "Операции", cs: "Operace", tr: "Operasyonlar", zh: "操作", "zh-TW": "操作", ja: "工程", ko: "가공", ar: "عمليات" },
      buttons: [
        { label: { fr: "Surfaçage", en: "Facing", de: "Plandrehen", es: "Planeado", it: "Spianatura", pt: "Faceamento", pl: "Przecieranie", ru: "Торцевание", cs: "Čelní frézování", tr: "Yüzey frezeleme", zh: "面铣", "zh-TW": "面銑", ja: "面削り", ko: "페이싱", ar: "تسوية السطح" }, icon: "<path d=\"M3 15h18M5 15v4h14v-4\"/><path d=\"M8 11h8M12 4v7\"/><path d=\"M9 11l3-3 3 3\"/>" },
        { label: { fr: "Contournage", en: "Contour", de: "Konturfräsen", es: "Contorneado", it: "Contornatura", pt: "Contorno", pl: "Konturowanie", ru: "Контурная обработка", cs: "Obvodové frézování", tr: "Çevre", zh: "轮廓铣", "zh-TW": "輪廓加工", ja: "外形加工", ko: "컨투어", ar: "محيط" }, icon: "<rect x=\"6\" y=\"7\" width=\"12\" height=\"10\" rx=\"1\"/><path d=\"M3 4h18v16H3z\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Poche", en: "Pocket", de: "Tasche", es: "Bolsillo", it: "Tasca", pt: "Cavidade", pl: "Kieszeń", ru: "Выборка кармана", cs: "Kapsa", tr: "Cep", zh: "型腔铣", "zh-TW": "挖槽", ja: "ポケット加工", ko: "포켓", ar: "تجويف" }, icon: "<rect x=\"3\" y=\"5\" width=\"18\" height=\"14\" rx=\"1\"/><rect x=\"7\" y=\"9\" width=\"10\" height=\"6\"/><path d=\"M9 12h6\"/>" },
        { label: { fr: "Perçage", en: "Drilling", de: "Bohren", es: "Taladrado", it: "Foratura", pt: "Furação", pl: "Wiercenie", ru: "Сверление", cs: "Vrtání", tr: "Delme", zh: "钻孔", "zh-TW": "鑽孔", ja: "穴あけ加工", ko: "드릴링", ar: "ثقب" }, icon: "<path d=\"M12 3v12M9 6h6M10 15l2 5 2-5z\"/><path d=\"M4 20h16\"/>" },
        { label: { fr: "Chanfrein", en: "Chamfer", de: "Fase", es: "Chaflán", it: "Smussatura", pt: "Chanfro", pl: "Fazowanie", ru: "Снятие фаски", cs: "Zkosení", tr: "Pah", zh: "倒角", "zh-TW": "倒角", ja: "面取り", ko: "모따기", ar: "شطف" }, icon: "<path d=\"M4 20V9l5-5h11v16z\"/><path d=\"M4 9l5-5\" stroke-width=\"2.5\"/>" },
        { label: { fr: "Ébavurage", en: "Deburring", de: "Entgraten", es: "Desbarbado", it: "Sbavatura", pt: "Rebarbação", pl: "Usuwanie zadziorów", ru: "Удаление заусенцев", cs: "Odstranění otřepů", tr: "Çapak alma", zh: "去毛刺", "zh-TW": "去毛邊", ja: "バリ取り", ko: "버 제거", ar: "إزالة الحواف" }, icon: "<path d=\"M4 20V6l2-2h14v16z\"/><path d=\"M4 6l2-2\" stroke-width=\"2.5\"/><path d=\"M9 12h7M9 16h5\"/>" },
        { label: { fr: "Gravure", en: "Engraving", de: "Gravieren", es: "Grabado", it: "Incisione", pt: "Gravação", pl: "Grawerowanie", ru: "Гравировка", cs: "Rytí", tr: "Kazıma", zh: "雕刻", "zh-TW": "雕刻", ja: "彫刻", ko: "각인", ar: "نقش" }, icon: "<path d=\"M4 18c3-8 5 2 8-6s5 2 8-4\"/><path d=\"M3 21h18\"/>" },
      ],
    },
    {
      label: { fr: "Opérations 3D", en: "3D operations", de: "3D-Bearbeitungen", es: "Operaciones 3D", it: "Operazioni 3D", pt: "Operações 3D", pl: "Operacje 3D", ru: "3D-операции", cs: "3D operace", tr: "3D işlemler", zh: "3D 工序", "zh-TW": "3D 工序", ja: "3D工程", ko: "3D 작업", ar: "عمليات ثلاثية الأبعاد" },
      buttons: [
        { label: { fr: "Ébauche 3D", en: "3D roughing", de: "3D-Schruppen", es: "Desbaste 3D", it: "Sgrossatura 3D", pt: "Desbaste 3D", pl: "Obróbka zgrubna 3D", ru: "3D-черновая обработка", cs: "3D hrubování", tr: "3D kaba işleme", zh: "3D 粗加工", "zh-TW": "3D 粗加工", ja: "3D荒加工", ko: "3D 황삭", ar: "تخشين ثلاثي الأبعاد" }, icon: "<path d=\"M3 20h18M4 20l4-5h3l3-5h3l3-5\"/><path d=\"M4 16h4M8 12h3M11 8h3\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Niveaux Z", en: "Z-level", de: "Z-Ebenen", es: "Niveles Z", it: "Livelli Z", pt: "Níveis Z", pl: "Poziomy Z", ru: "Уровни Z", cs: "Hladiny Z", tr: "Z seviyeleri", zh: "Z 层加工", "zh-TW": "Z 層加工", ja: "Zレベル", ko: "Z 레벨", ar: "مستويات Z" }, icon: "<path d=\"M3 20c4-1 5-6 9-6s5-5 9-6\"/><path d=\"M5 17h14M8 13h9M11 9h6\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Finition parallèle", en: "Parallel finishing", de: "Parallelschlichten", es: "Acabado paralelo", it: "Finitura parallela", pt: "Acabamento paralelo", pl: "Wykończenie równoległe", ru: "Параллельная чистовая обработка", cs: "Paralelní dokončování", tr: "Paralel bitirme", zh: "平行精加工", "zh-TW": "平行精加工", ja: "平行仕上げ", ko: "평행 정삭", ar: "تشطيب متوازٍ" }, icon: "<path d=\"M3 18c4-6 6 2 9-4s6 0 9-6\"/><path d=\"M3 14c4-6 6 2 9-4s6 0 9-6M3 22c4-6 6 2 9-4s6 0 9-6\"/>" },
      ],
    },
    {
      label: { fr: "Tournage", en: "Turning", de: "Drehen", es: "Torneado", it: "Tornitura", pt: "Torneamento", pl: "Toczenie", ru: "Точение", cs: "Soustružení", tr: "Tornalama", zh: "车削", "zh-TW": "車削", ja: "旋削", ko: "선삭", ar: "الخراطة" },
      buttons: [
        { label: { fr: "Dressage", en: "Facing", de: "Plandrehen", es: "Refrentado", it: "Sfacciatura", pt: "Faceamento", pl: "Planowanie", ru: "Подрезка торца", cs: "Čelní soustružení", tr: "Alın tornalama", zh: "车端面", "zh-TW": "車端面", ja: "端面加工", ko: "단면 가공", ar: "خراطة وجهية" }, icon: "<rect x=\"4\" y=\"9\" width=\"12\" height=\"9\"/><path d=\"M16 5v16M16 9l4-4\"/>" },
        { label: { fr: "Chariotage", en: "Rough turning", de: "Schruppdrehen", es: "Cilindrado de desbaste", it: "Sgrossatura al tornio", pt: "Torneamento de desbaste", pl: "Toczenie zgrubne", ru: "Черновое точение", cs: "Hrubovací soustružení", tr: "Kaba tornalama", zh: "粗车", "zh-TW": "粗車", ja: "荒旋削", ko: "황삭 선삭", ar: "خراطة تخشين" }, icon: "<path d=\"M3 16h18M3 8h7v8M10 11h11\"/><path d=\"M14 8l3 3 3-3\" />" },
        { label: { fr: "Finition ext.", en: "Finish turning", de: "Schlichtdrehen", es: "Acabado ext.", it: "Finitura est.", pt: "Acabamento ext.", pl: "Wykończenie zewn.", ru: "Чистовое точение", cs: "Dokončování vněj.", tr: "Dış bitirme", zh: "外圆精车", "zh-TW": "外徑精車", ja: "外径仕上げ", ko: "외경 정삭", ar: "تشطيب خارجي" }, icon: "<path d=\"M3 17h18M3 7h6l4 4h8\"/><path d=\"M15 8l2 3 3-3\"/>" },
        { label: { fr: "Perçage axial", en: "Axial drilling", de: "Axialbohren", es: "Taladrado axial", it: "Foratura assiale", pt: "Furação axial", pl: "Wiercenie osiowe", ru: "Осевое сверление", cs: "Axiální vrtání", tr: "Eksenel delme", zh: "轴向钻孔", "zh-TW": "軸向鑽孔", ja: "軸方向穴あけ", ko: "축 방향 드릴링", ar: "ثقب محوري" }, icon: "<rect x=\"9\" y=\"5\" width=\"12\" height=\"14\"/><path d=\"M2 12h13l2-2M15 12l2 2\"/>" },
        { label: { fr: "Alésage ébauche", en: "Rough boring", de: "Schruppausdrehen", es: "Mandrinado de desbaste", it: "Alesatura di sgrossatura", pt: "Mandrilamento de desbaste", pl: "Wytaczanie zgrubne", ru: "Черновое растачивание", cs: "Hrubovací vyvrtávání", tr: "Kaba delik işleme", zh: "粗镗", "zh-TW": "粗搪", ja: "荒中ぐり", ko: "황삭 보링", ar: "تجويف تخشين" }, icon: "<path d=\"M3 5h18v5H12v4h9v5H3\"/><path d=\"M6 12h9\"/>" },
        { label: { fr: "Alésage finition", en: "Finish boring", de: "Schlichtausdrehen", es: "Mandrinado de acabado", it: "Alesatura di finitura", pt: "Mandrilamento de acabamento", pl: "Wytaczanie wykończeniowe", ru: "Чистовое растачивание", cs: "Dokončovací vyvrtávání", tr: "Bitirme delik işleme", zh: "精镗", "zh-TW": "精搪", ja: "仕上げ中ぐり", ko: "정삭 보링", ar: "تجويف تشطيب" }, icon: "<path d=\"M3 5h18v6H3M3 19h18v-5H3\"/><path d=\"M5 12.500h14\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Gorge", en: "Grooving", de: "Einstechen", es: "Ranurado", it: "Gola", pt: "Canal", pl: "Rowek", ru: "Канавка", cs: "Zápich", tr: "Kanal", zh: "切槽", "zh-TW": "切槽", ja: "溝入れ", ko: "홈 가공", ar: "تحزيز" }, icon: "<path d=\"M3 15h7v4h4v-4h7M3 7h18\"/><path d=\"M12 3v8\"/>" },
        { label: { fr: "Filetage", en: "Threading", de: "Gewindedrehen", es: "Roscado", it: "Filettatura", pt: "Roscamento", pl: "Toczenie gwintu", ru: "Нарезание резьбы", cs: "Soustružení závitu", tr: "Diş çekme", zh: "车螺纹", "zh-TW": "車螺紋", ja: "ねじ切り", ko: "나사 절삭", ar: "قلوظة" }, icon: "<path d=\"M3 17l2-3 2 3 2-3 2 3 2-3 2 3 2-3 2 3M3 7h18\"/>" },
        { label: { fr: "Tronçonnage", en: "Parting off", de: "Abstechen", es: "Tronzado", it: "Troncatura", pt: "Corte (bedame)", pl: "Przecinanie", ru: "Отрезка", cs: "Upichování", tr: "Kesme", zh: "切断", "zh-TW": "切斷", ja: "突切り", ko: "절단", ar: "قطع" }, icon: "<rect x=\"3\" y=\"7\" width=\"8\" height=\"10\"/><rect x=\"14\" y=\"7\" width=\"7\" height=\"10\"/><path d=\"M12.500 3v18\"/>" },
      ],
    },
    {
      label: { fr: "Outils", en: "Tools", de: "Werkzeuge", es: "Herramientas", it: "Utensili", pt: "Ferramentas", pl: "Narzędzia", ru: "Инструменты", cs: "Nástroje", tr: "Takımlar", zh: "刀具", "zh-TW": "刀具", ja: "工具", ko: "공구", ar: "أدوات" },
      buttons: [
        { label: { fr: "Bibliothèque", en: "Library", de: "Bibliothek", es: "Biblioteca", it: "Libreria", pt: "Biblioteca", pl: "Biblioteka", ru: "Библиотека", cs: "Knihovna", tr: "Kitaplık", zh: "库", "zh-TW": "刀具庫", ja: "ライブラリ", ko: "라이브러리", ar: "المكتبة" }, icon: "<path d=\"M5 20V8l3-4 3 4v12z\"/><path d=\"M5 12h6M14 20V6h5v14zM14 10h5\"/>" },
        { label: { fr: "Charger le magasin", en: "Load magazine", de: "Magazin laden", es: "Cargar el almacén", it: "Carica il magazzino", pt: "Carregar o magazine", pl: "Załaduj magazyn", ru: "Загрузить магазин", cs: "Naložit magazín", tr: "Magazini yükle", zh: "装载刀库", "zh-TW": "載入刀庫", ja: "マガジンをロード", ko: "매거진 로드", ar: "تحميل المخزن" }, icon: "<circle cx=\"12\" cy=\"12\" r=\"8\"/><circle cx=\"12\" cy=\"6.5\" r=\"1.5\"/><circle cx=\"17.5\" cy=\"12\" r=\"1.5\"/><circle cx=\"12\" cy=\"17.5\" r=\"1.5\"/><circle cx=\"6.5\" cy=\"12\" r=\"1.5\"/>" },
      ],
    },
    {
      label: { fr: "Simulation", en: "Simulation", de: "Simulation", es: "Simulación", it: "Simulazione", pt: "Simulação", pl: "Symulacja", ru: "Симуляция", cs: "Simulace", tr: "Simülasyon", zh: "仿真", "zh-TW": "模擬", ja: "シミュレーション", ko: "시뮬레이션", ar: "محاكاة" },
      buttons: [
        { label: { fr: "Afficher la machine", en: "Show machine", de: "Maschine anzeigen", es: "Mostrar la máquina", it: "Mostra la macchina", pt: "Mostrar a máquina", pl: "Pokaż maszynę", ru: "Показать станок", cs: "Zobrazit stroj", tr: "Makineyi göster", zh: "显示机床", "zh-TW": "顯示工具機", ja: "マシンを表示", ko: "머신 표시", ar: "إظهار الآلة" }, icon: "<path d=\"M3 20h18M5 20V9h5v11M10 13h9v7\"/><path d=\"M14 13V4h3v9\"/><path d=\"M7 9V6\"/>" },
        { label: { fr: "Simuler", en: "Simulate", de: "Simulieren", es: "Simular", it: "Simula", pt: "Simular", pl: "Symuluj", ru: "Симулировать", cs: "Simulovat", tr: "Simüle et", zh: "仿真", "zh-TW": "模擬", ja: "シミュレート", ko: "시뮬레이션", ar: "محاكاة" }, icon: "<path d=\"M4 18V8l8-4 8 4v10l-8 4z\"/><path d=\"M10 9l5 3-5 3z\" fill=\"currentColor\"/>" },
        { label: { fr: "Générer le G-code", en: "Generate G-code", de: "G-Code erzeugen", es: "Generar el G-code", it: "Genera il G-code", pt: "Gerar o G-code", pl: "Wygeneruj G-code", ru: "Сгенерировать G-code", cs: "Generovat G-code", tr: "G-code oluştur", zh: "生成 G 代码", "zh-TW": "產生 G-code", ja: "Gコードを生成", ko: "G-code 생성", ar: "توليد G-code" }, icon: "<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M14 3v5h5\"/><path d=\"M9 13l-2 2 2 2M15 13l2 2-2 2M13 12l-2 6\"/>" },
      ],
    },
  ],
  quote: [
    {
      label: { fr: "Devis", en: "Quote", de: "Angebot", es: "Presupuesto", it: "Preventivo", pt: "Orçamento", pl: "Oferta", ru: "Смета", cs: "Nabídka", tr: "Teklif", zh: "报价单", "zh-TW": "報價單", ja: "見積書", ko: "견적", ar: "عرض السعر" },
      buttons: [
        { label: { fr: "Nouveau devis", en: "New quote", de: "Neues Angebot", es: "Nuevo presupuesto", it: "Nuovo preventivo", pt: "Novo orçamento", pl: "Nowa oferta", ru: "Новая смета", cs: "Nová nabídka", tr: "Yeni teklif", zh: "新建报价单", "zh-TW": "新增報價單", ja: "新しい見積書", ko: "새 견적", ar: "عرض سعر جديد" }, icon: "<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M14 3v5h5M12 11v6M9 14h6\"/>" },
        { label: { fr: "Enregistrer", en: "Save", de: "Speichern", es: "Guardar", it: "Salva", pt: "Salvar", pl: "Zapisz", ru: "Сохранить", cs: "Uložit", tr: "Kaydet", zh: "保存", "zh-TW": "儲存", ja: "保存", ko: "저장", ar: "حفظ" }, icon: "<path d=\"M5 3h11l3 3v15H5z\"/><path d=\"M8 3v6h8V3M8 21v-7h8v7\"/>" },
        { label: { fr: "Devis PDF", en: "Quote PDF", de: "Angebot als PDF", es: "Presupuesto PDF", it: "Preventivo PDF", pt: "Orçamento em PDF", pl: "Oferta PDF", ru: "Смета PDF", cs: "PDF nabídky", tr: "Teklif PDF", zh: "报价单 PDF", "zh-TW": "報價單 PDF", ja: "見積書PDF", ko: "견적 PDF", ar: "عرض سعر PDF" }, icon: "<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M14 3v5h5\"/><path d=\"M9 12h6M9 15h6M9 18h4\"/>" },
      ],
    },
    {
      label: { fr: "Atelier", en: "Shop", de: "Werkstatt", es: "Taller", it: "Officina", pt: "Oficina", pl: "Warsztat", ru: "Мастерская", cs: "Dílna", tr: "Atölye", zh: "车间", "zh-TW": "工廠", ja: "工場", ko: "작업장", ar: "الورشة" },
      buttons: [
        { label: { fr: "Machines et tarifs", en: "Machines and rates", de: "Maschinen und Tarife", es: "Máquinas y tarifas", it: "Macchine e tariffe", pt: "Máquinas e tarifas", pl: "Maszyny i stawki", ru: "Станки и тарифы", cs: "Stroje a sazby", tr: "Makineler ve ücretler", zh: "机床和费率", "zh-TW": "機器與費率", ja: "マシンと料金", ko: "머신 및 요율", ar: "الآلات والأسعار" }, icon: "<path d=\"M3 21h18M5 21V9l7-5 7 5v12\"/><path d=\"M9 21v-6h6v6\"/>" },
      ],
    },
  ],
  mesh: [
    {
      label: { fr: "Importer", en: "Import", de: "Importieren", es: "Importar", it: "Importa", pt: "Importar", pl: "Import", ru: "Импорт", cs: "Import", tr: "İçe aktar", zh: "导入", "zh-TW": "匯入", ja: "インポート", ko: "가져오기", ar: "استيراد" },
      buttons: [
        { label: { fr: "Importer un maillage", en: "Import mesh", de: "Netz importieren", es: "Importar malla", it: "Importa mesh", pt: "Importar malha", pl: "Importuj siatkę", ru: "Импортировать сетку", cs: "Importovat síť", tr: "Ağ içe aktar", zh: "导入网格", "zh-TW": "匯入網格", ja: "メッシュをインポート", ko: "메시 가져오기", ar: "استيراد شبكة" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\"/><path d=\"M9 7l3 11M14 14l-2 4M17 10l-5 8\"/>" },
      ],
    },
    {
      label: { fr: "Réparer", en: "Repair", de: "Reparieren", es: "Reparar", it: "Ripara", pt: "Reparar", pl: "Napraw", ru: "Исправить", cs: "Opravit", tr: "Onar", zh: "修复", "zh-TW": "修復", ja: "修復", ko: "복구", ar: "إصلاح" },
      buttons: [
        { label: { fr: "Réparer", en: "Repair", de: "Reparieren", es: "Reparar", it: "Ripara", pt: "Reparar", pl: "Napraw", ru: "Исправить", cs: "Opravit", tr: "Onar", zh: "修复", "zh-TW": "修復", ja: "修復", ko: "복구", ar: "إصلاح" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\" stroke-dasharray=\"2 1.5\"/><path d=\"m14 4 6 6M17 4l3 3-6 6-3-3z\"/>" },
        { label: { fr: "Simplifier", en: "Simplify", de: "Vereinfachen", es: "Simplificar", it: "Semplifica", pt: "Simplificar", pl: "Uprość", ru: "Упростить", cs: "Zjednodušit", tr: "Basitleştir", zh: "简化", "zh-TW": "簡化", ja: "簡略化", ko: "단순화", ar: "تبسيط" }, icon: "<path d=\"M3 18 8 6l4 6 4-4 5 10z\"/><path d=\"M8 6l8 2M12 12l9 6\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Lisser", en: "Smooth", de: "Glätten", es: "Suavizar", it: "Leviga", pt: "Suavizar", pl: "Wygładź", ru: "Сгладить", cs: "Vyhladit", tr: "Yumuşat", zh: "平滑", "zh-TW": "平滑", ja: "スムーズ", ko: "스무딩", ar: "تنعيم" }, icon: "<path d=\"M3 17c3-8 6-8 9-3s6 5 9-3\"/><path d=\"M3 20l3-5 3 2 3-4 3 3 3-4 3 3\" stroke-dasharray=\"2 1.5\"/>" },
      ],
    },
    {
      label: { fr: "Modifier", en: "Edit", de: "Bearbeiten", es: "Modificar", it: "Modifica", pt: "Modificar", pl: "Modyfikuj", ru: "Изменить", cs: "Upravit", tr: "Düzenle", zh: "编辑", "zh-TW": "編輯", ja: "編集", ko: "수정", ar: "تعديل" },
      buttons: [
        { label: { fr: "Booléen", en: "Boolean", de: "Boolesch", es: "Booleana", it: "Booleana", pt: "Booleana", pl: "Logiczna", ru: "Булева операция", cs: "Booleovská operace", tr: "Boole", zh: "布尔运算", "zh-TW": "布林運算", ja: "ブーリアン", ko: "불리언", ar: "عملية منطقية" }, icon: "<path d=\"M4 9h9v9H4z\"/><path d=\"M10 5h10v10H10z\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Couper par un plan", en: "Cut by plane", de: "Mit Ebene schneiden", es: "Cortar por un plano", it: "Taglia con un piano", pt: "Cortar por um plano", pl: "Przetnij płaszczyzną", ru: "Разрезать плоскостью", cs: "Řezat rovinou", tr: "Düzlemle kes", zh: "用平面切割", "zh-TW": "以平面切割", ja: "平面でカット", ko: "평면으로 자르기", ar: "قطع بمستوى" }, icon: "<path d=\"M5 6h14v13H5z\"/><path d=\"M2 12h20\" stroke-dasharray=\"3 2\"/><path d=\"m18 9 3 3-3 3\"/>" },
      ],
    },
    {
      label: { fr: "Texture", en: "Texture", de: "Textur", es: "Textura", it: "Texture", pt: "Textura", pl: "Tekstura", ru: "Текстура", cs: "Textura", tr: "Doku", zh: "纹理", "zh-TW": "紋理", ja: "テクスチャ", ko: "텍스처", ar: "نسيج" },
      buttons: [
        { label: { fr: "Texture en relief", en: "Relief texture", de: "Relieftextur", es: "Textura en relieve", it: "Texture in rilievo", pt: "Textura em relevo", pl: "Tekstura wypukła", ru: "Рельефная текстура", cs: "Reliéfní textura", tr: "Kabartma doku", zh: "浮雕纹理", "zh-TW": "浮雕紋理", ja: "レリーフテクスチャ", ko: "양각 텍스처", ar: "نسيج بارز" }, icon: "<path d=\"M4 4h16v16H4z\"/><path d=\"M4 12 12 4l8 8-8 8z\"/><path d=\"M4 4l16 16M20 4 4 20\" stroke-dasharray=\"1.5 1.5\"/>" },
      ],
    },
    {
      label: { fr: "Convertir", en: "Convert", de: "Umwandeln", es: "Convertir", it: "Converti", pt: "Converter", pl: "Konwertuj", ru: "Преобразовать", cs: "Převést", tr: "Dönüştür", zh: "转换", "zh-TW": "轉換", ja: "変換", ko: "변환", ar: "تحويل" },
      buttons: [
        { label: { fr: "Convertir en solide", en: "Convert to solid", de: "In Volumenkörper umwandeln", es: "Convertir en sólido", it: "Converti in solido", pt: "Converter em sólido", pl: "Konwertuj na bryłę", ru: "Преобразовать в тело", cs: "Převést na objemové těleso", tr: "Katıya dönüştür", zh: "转换为实体", "zh-TW": "轉換為實體", ja: "ソリッドに変換", ko: "솔리드로 변환", ar: "تحويل إلى جسم صلب" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\" stroke-dasharray=\"2 1.5\"/><path d=\"M12 3l7 4v8l-7 4-7-4V7z\"/>" },
      ],
    },
    {
      label: { fr: "Analyse", en: "Analysis", de: "Analyse", es: "Análisis", it: "Analisi", pt: "Análise", pl: "Analiza", ru: "Анализ", cs: "Analýza", tr: "Analiz", zh: "分析", "zh-TW": "分析", ja: "解析", ko: "분석", ar: "تحليل" },
      buttons: [
        { label: { fr: "Diagnostic", en: "Diagnosis", de: "Diagnose", es: "Diagnóstico", it: "Diagnosi", pt: "Diagnóstico", pl: "Diagnostyka", ru: "Диагностика", cs: "Diagnostika", tr: "Tanılama", zh: "诊断", "zh-TW": "診斷", ja: "診断", ko: "진단", ar: "تشخيص" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\"/><circle cx=\"17\" cy=\"7\" r=\"3\"/><path d=\"m19 9 2 2\"/>" },
      ],
    },
    {
      label: { fr: "Rétro-conception", en: "Reverse engineering", de: "Reverse Engineering", es: "Ingeniería inversa", it: "Reverse engineering", pt: "Engenharia reversa", pl: "Inżynieria odwrotna", ru: "Обратное проектирование", cs: "Reverzní inženýrství", tr: "Tersine mühendislik", zh: "逆向工程", "zh-TW": "逆向工程", ja: "リバースエンジニアリング", ko: "역설계", ar: "الهندسة العكسية" },
      buttons: [
        { label: { fr: "Zones", en: "Regions", de: "Bereiche", es: "Zonas", it: "Zone", pt: "Zonas", pl: "Obszary", ru: "Области", cs: "Oblasti", tr: "Bölgeler", zh: "区域", "zh-TW": "區域", ja: "領域", ko: "영역", ar: "المناطق" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\"/><path d=\"M9 7l2 11M14 14l3-4\" stroke-dasharray=\"2 1.5\"/><circle cx=\"7\" cy=\"15\" r=\"1.2\"/><circle cx=\"16\" cy=\"15\" r=\"1.2\"/>" },
        { label: { fr: "Plan depuis une zone", en: "Plane from region", de: "Ebene aus Bereich", es: "Plano desde una zona", it: "Piano da una zona", pt: "Plano a partir de uma zona", pl: "Płaszczyzna z obszaru", ru: "Плоскость по области", cs: "Rovina z oblasti", tr: "Bölgeden düzlem", zh: "由区域生成平面", "zh-TW": "由區域產生平面", ja: "領域から平面", ko: "영역에서 평면", ar: "مستوى من منطقة" }, icon: "<path d=\"M3 15l7-4 11 2-7 4z\"/><path d=\"M6 12 9 6l4 4 3-3 3 5\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Cylindre depuis une zone", en: "Cylinder from region", de: "Zylinder aus Bereich", es: "Cilindro desde una zona", it: "Cilindro da una zona", pt: "Cilindro a partir de uma zona", pl: "Walec z obszaru", ru: "Цилиндр по области", cs: "Válec z oblasti", tr: "Bölgeden silindir", zh: "由区域生成圆柱", "zh-TW": "由區域產生圓柱", ja: "領域から円柱", ko: "영역에서 원통", ar: "أسطوانة من منطقة" }, icon: "<ellipse cx=\"12\" cy=\"6\" rx=\"6\" ry=\"2.5\"/><path d=\"M6 6v12c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V6\"/><path d=\"M12 2v20\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Réajuster", en: "Refit", de: "Neu anpassen", es: "Reajustar", it: "Riadatta", pt: "Reajustar", pl: "Dopasuj ponownie", ru: "Подогнать заново", cs: "Přizpůsobit znovu", tr: "Yeniden uydur", zh: "重新拟合", "zh-TW": "重新擬合", ja: "再フィット", ko: "다시 맞추기", ar: "إعادة الملاءمة" }, icon: "<path d=\"M4 12a8 8 0 0 1 14-5l2-2v6h-6l2-2a5 5 0 1 0 1 5\"/>" },
        { label: { fr: "Esquisse de section", en: "Section sketch", de: "Schnittskizze", es: "Croquis de sección", it: "Schizzo di sezione", pt: "Esboço de secção", pl: "Szkic przekroju", ru: "Эскиз сечения", cs: "Skica řezu", tr: "Kesit taslağı", zh: "截面草图", "zh-TW": "截面草圖", ja: "断面スケッチ", ko: "단면 스케치", ar: "رسم مقطع" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\" stroke-dasharray=\"2 1.5\"/><path d=\"M2 13h20\"/><path d=\"M6 13l3-5 3 5 3-3 3 3\"/>" },
        { label: { fr: "Carte d'écarts", en: "Deviation map", de: "Abweichungskarte", es: "Mapa de desviaciones", it: "Mappa degli scostamenti", pt: "Mapa de desvios", pl: "Mapa odchyłek", ru: "Карта отклонений", cs: "Mapa odchylek", tr: "Sapma haritası", zh: "偏差图", "zh-TW": "偏差圖", ja: "偏差マップ", ko: "편차 맵", ar: "خريطة الانحرافات" }, icon: "<path d=\"M4 18 9 7l5 7 3-4 3 8z\"/><path d=\"M3 21h4M10 21h4M17 21h4\" stroke-width=\"2.5\"/>" },
      ],
    },
    {
      label: { fr: "Reconstruire", en: "Rebuild", de: "Neu aufbauen", es: "Reconstruir", it: "Ricostruisci", pt: "Reconstruir", pl: "Odbuduj", ru: "Восстановить", cs: "Znovu sestavit", tr: "Yeniden oluştur", zh: "重建", "zh-TW": "重建", ja: "再構築", ko: "재구성", ar: "إعادة البناء" },
      buttons: [
        { label: { fr: "Reconstruire l'arbre", en: "Rebuild the tree", de: "Baum neu aufbauen", es: "Reconstruir el árbol", it: "Ricostruisci l'albero", pt: "Reconstruir a árvore", pl: "Odbuduj drzewo", ru: "Восстановить дерево", cs: "Znovu sestavit strom", tr: "Ağacı yeniden oluştur", zh: "重建特征树", "zh-TW": "重建特徵樹", ja: "ツリーを再構築", ko: "트리 재구성", ar: "إعادة بناء الشجرة" }, icon: "<path d=\"M4 4h6v4H4zM8 8v4h4M12 12h6v4h-6zM8 12v6h4M12 18h6v3h-6z\"/>" },
      ],
    },
  ],
  surface: [
    {
      label: { fr: "Créer", en: "Create", de: "Erstellen", es: "Crear", it: "Crea", pt: "Criar", pl: "Utwórz", ru: "Создать", cs: "Vytvořit", tr: "Oluştur", zh: "创建", "zh-TW": "建立", ja: "作成", ko: "생성", ar: "إنشاء" },
      buttons: [
        { label: { fr: "Extrusion surfacique", en: "Extruded surface", de: "Extrudierte Fläche", es: "Superficie extruida", it: "Superficie estrusa", pt: "Superfície extrudida", pl: "Powierzchnia wyciągnięta", ru: "Поверхность выдавливания", cs: "Vysunutá plocha", tr: "Ekstrüzyon yüzeyi", zh: "拉伸曲面", "zh-TW": "拉伸曲面", ja: "押し出しサーフェス", ko: "돌출 곡면", ar: "سطح مبثوق" }, icon: "<path d=\"M4 17c3-3 6 1 10-2l5-3\"/><path d=\"M4 9c3-3 6 1 10-2l5-3\"/><path d=\"M4 17V9M19 12V4\"/>" },
        { label: { fr: "Révolution surfacique", en: "Revolved surface", de: "Rotationsfläche", es: "Superficie de revolución", it: "Superficie di rivoluzione", pt: "Superfície de revolução", pl: "Powierzchnia obrotowa", ru: "Поверхность вращения", cs: "Rotační plocha", tr: "Döndürme yüzeyi", zh: "旋转曲面", "zh-TW": "旋轉曲面", ja: "回転サーフェス", ko: "회전 곡면", ar: "سطح دوراني" }, icon: "<path d=\"M12 3v18\" stroke-dasharray=\"2 2\"/><path d=\"M8 6c-4 2-4 10 0 12\"/><path d=\"M16 6c4 2 4 10 0 12\" stroke-dasharray=\"2 1.5\"/><path d=\"m18 15 -2 3-3-1\"/>" },
        { label: { fr: "Balayage surfacique", en: "Swept surface", de: "Gesweepte Fläche", es: "Superficie de barrido", it: "Superficie di sweep", pt: "Superfície de varredura", pl: "Powierzchnia przeciągnięta", ru: "Поверхность по траектории", cs: "Tažená plocha", tr: "Süpürme yüzeyi", zh: "扫掠曲面", "zh-TW": "掃掠曲面", ja: "スイープサーフェス", ko: "스윕 곡면", ar: "سطح مسحوب" }, icon: "<path d=\"M4 19c5 0 6-13 12-13h4\"/><path d=\"M4 15v8M20 2v8\"/><path d=\"M4 15c5 0 6-13 12-13h4\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Lissage surfacique", en: "Lofted surface", de: "Ausgeformte Fläche", es: "Superficie de recubrimiento", it: "Superficie loft", pt: "Superfície de transição", pl: "Powierzchnia wyciągnięta po profilach", ru: "Поверхность по сечениям", cs: "Plocha šablonováním", tr: "Loft yüzeyi", zh: "放样曲面", "zh-TW": "疊層拉伸曲面", ja: "ロフトサーフェス", ko: "로프트 곡면", ar: "سطح انتقالي" }, icon: "<path d=\"M3 19c3-2 6-2 9 0\"/><path d=\"M6 11c3-2 6-2 9 0\"/><path d=\"M10 4c3-1.5 6-1.5 9 0\"/><path d=\"M3 19 6 11l4-7M12 19l3-8 4-7\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Surface plane", en: "Planar surface", de: "Ebene Fläche", es: "Superficie plana", it: "Superficie piana", pt: "Superfície plana", pl: "Powierzchnia płaska", ru: "Плоская поверхность", cs: "Rovinná plocha", tr: "Düzlemsel yüzey", zh: "平面曲面", "zh-TW": "平面曲面", ja: "平面サーフェス", ko: "평면 곡면", ar: "سطح مستوٍ" }, icon: "<path d=\"M3 16 8 7h13l-5 9z\"/><path d=\"M6 13h9\" stroke-dasharray=\"2 1.5\"/>" },
        { label: { fr: "Remplissage", en: "Fill surface", de: "Füllfläche", es: "Superficie de relleno", it: "Superficie di riempimento", pt: "Superfície de preenchimento", pl: "Powierzchnia wypełniająca", ru: "Поверхность заполнения", cs: "Výplňová plocha", tr: "Dolgu yüzeyi", zh: "填充曲面", "zh-TW": "填充曲面", ja: "フィルサーフェス", ko: "채우기 곡면", ar: "سطح تعبئة" }, icon: "<path d=\"M4 17c2-8 14-8 16 0\"/><path d=\"M4 17c4 3 12 3 16 0\"/><path d=\"M8 15c2-3 6-3 8 0\" stroke-dasharray=\"2 1.5\"/>" },
      ],
    },
    {
      label: { fr: "Modifier", en: "Edit", de: "Bearbeiten", es: "Modificar", it: "Modifica", pt: "Modificar", pl: "Edycja", ru: "Изменить", cs: "Úpravy", tr: "Düzenle", zh: "编辑", "zh-TW": "編輯", ja: "編集", ko: "편집", ar: "تعديل" },
      buttons: [
        { label: { fr: "Décaler une surface", en: "Offset surface", de: "Fläche versetzen", es: "Desfasar superficie", it: "Offset superficie", pt: "Deslocar superfície", pl: "Odsunięcie powierzchni", ru: "Смещение поверхности", cs: "Odsadit plochu", tr: "Yüzey ötele", zh: "偏移曲面", "zh-TW": "偏移曲面", ja: "サーフェスをオフセット", ko: "곡면 오프셋", ar: "إزاحة سطح" }, icon: "<path d=\"M3 18c5-6 13-6 18 0\"/><path d=\"M3 12c5-6 13-6 18 0\" stroke-dasharray=\"2 1.5\"/><path d=\"M12 13v-4m-2 2 2-2 2 2\"/>" },
        { label: { fr: "Coudre des surfaces", en: "Knit surfaces", de: "Flächen vernähen", es: "Coser superficies", it: "Cucire superfici", pt: "Costurar superfícies", pl: "Zszyj powierzchnie", ru: "Сшить поверхности", cs: "Sešít plochy", tr: "Yüzeyleri dik", zh: "缝合曲面", "zh-TW": "縫合曲面", ja: "サーフェスを縫合", ko: "곡면 붙이기", ar: "خياطة الأسطح" }, icon: "<path d=\"M3 15c3-5 6-5 9 0\"/><path d=\"M12 15c3-5 6-5 9 0\"/><path d=\"M10 12l4 4M14 12l-4 4\"/>" },
        { label: { fr: "Découper une surface", en: "Trim surface", de: "Fläche trimmen", es: "Recortar superficie", it: "Taglia superficie", pt: "Aparar superfície", pl: "Przytnij powierzchnię", ru: "Обрезать поверхность", cs: "Oříznout plochu", tr: "Yüzeyi kırp", zh: "修剪曲面", "zh-TW": "修剪曲面", ja: "サーフェスをトリム", ko: "곡면 자르기", ar: "قص سطح" }, icon: "<path d=\"M3 17c5-6 13-6 18 0\"/><path d=\"M12 3v18\" stroke-dasharray=\"2 1.5\"/><path d=\"m15 8 3-3M18 8l-3-3\"/>" },
        { label: { fr: "Prolonger une surface", en: "Extend surface", de: "Fläche verlängern", es: "Extender superficie", it: "Estendi superficie", pt: "Estender superfície", pl: "Przedłuż powierzchnię", ru: "Продлить поверхность", cs: "Prodloužit plochu", tr: "Yüzeyi uzat", zh: "延伸曲面", "zh-TW": "延伸曲面", ja: "サーフェスを延長", ko: "곡면 연장", ar: "تمديد سطح" }, icon: "<path d=\"M3 17c4-5 8-6 11-6\"/><path d=\"M14 11h7\" stroke-dasharray=\"2 1.5\"/><path d=\"m18 8 3 3-3 3\"/>" },
        { label: { fr: "Extraire des faces", en: "Extract faces", de: "Flächen extrahieren", es: "Extraer caras", it: "Estrai facce", pt: "Extrair faces", pl: "Wyodrębnij ściany", ru: "Извлечь грани", cs: "Extrahovat plochy", tr: "Yüzleri çıkar", zh: "提取面", "zh-TW": "擷取面", ja: "面を抽出", ko: "면 추출", ar: "استخراج أوجه" }, icon: "<path d=\"M4 9l8-4 8 4v9l-8 4-8-4z\"/><path d=\"M12 13V3m-3 3 3-3 3 3\"/>" },
      ],
    },
    {
      label: { fr: "Vers solide", en: "To solid", de: "Zu Volumenkörper", es: "A sólido", it: "A solido", pt: "Para sólido", pl: "Na bryłę", ru: "В твёрдое тело", cs: "Na těleso", tr: "Katıya", zh: "转为实体", "zh-TW": "轉為實體", ja: "ソリッドへ", ko: "솔리드로", ar: "إلى مجسم" },
      buttons: [
        { label: { fr: "Épaissir", en: "Thicken", de: "Aufdicken", es: "Engrosar", it: "Ispessisci", pt: "Engrossar", pl: "Pogrubienie", ru: "Придать толщину", cs: "Zesílit", tr: "Kalınlaştır", zh: "加厚", "zh-TW": "加厚", ja: "厚み付け", ko: "두껍게 하기", ar: "زيادة السماكة" }, icon: "<path d=\"M3 15c5-5 13-5 18 0\"/><path d=\"M3 20c5-5 13-5 18 0\"/><path d=\"M3 15v5M21 15v5\"/><path d=\"M12 5v6m-2-2 2 2 2-2\"/>" },
        { label: { fr: "Fermer en volume", en: "Close into solid", de: "Zu Volumen schließen", es: "Cerrar en volumen", it: "Chiudi in volume", pt: "Fechar em volume", pl: "Zamknij w bryłę", ru: "Замкнуть в объём", cs: "Uzavřít do objemu", tr: "Hacme kapat", zh: "封闭成实体", "zh-TW": "封閉成實體", ja: "閉じてソリッド化", ko: "닫아서 솔리드화", ar: "إغلاق إلى حجم" }, icon: "<path d=\"M4 8l8-4 8 4v8l-8 4-8-4z\"/><path d=\"M4 8l8 4 8-4M12 12v8\"/>" },
        { label: { fr: "Couper par une surface", en: "Cut with surface", de: "Mit Fläche schneiden", es: "Cortar con superficie", it: "Taglia con superficie", pt: "Cortar com superfície", pl: "Przetnij powierzchnią", ru: "Отсечь поверхностью", cs: "Řezat plochou", tr: "Yüzeyle kes", zh: "用曲面切割", "zh-TW": "以曲面切割", ja: "サーフェスでカット", ko: "서피스로 자르기", ar: "قص بسطح" }, icon: "<path d=\"M4 7h16v12H4z\"/><path d=\"M2 15c5-6 9 2 20-5\" stroke-dasharray=\"3 2\"/>" },
        { label: { fr: "Remplacer une face", en: "Replace face", de: "Fläche ersetzen", es: "Reemplazar cara", it: "Sostituisci faccia", pt: "Substituir face", pl: "Zastąp ścianę", ru: "Заменить грань", cs: "Nahradit stěnu", tr: "Yüzü değiştir", zh: "替换面", "zh-TW": "取代面", ja: "面の置換", ko: "면 대체", ar: "استبدال وجه" }, icon: "<path d=\"M5 20V10h14v10z\"/><path d=\"M3 8c5-5 13-5 18 0\"/><path d=\"M12 13V7m-2 2 2-2 2 2\"/>" },
      ],
    },
    {
      label: { fr: "Analyses", en: "Analysis", de: "Analyse", es: "Análisis", it: "Analisi", pt: "Análises", pl: "Analizy", ru: "Анализ", cs: "Analýzy", tr: "Analiz", zh: "分析", "zh-TW": "分析", ja: "解析", ko: "분석", ar: "التحليل" },
      buttons: [
        { label: { fr: "Zébrures", en: "Zebra stripes", de: "Zebrastreifen", es: "Cebra", it: "Zebratura", pt: "Zebra", pl: "Zebra", ru: "Зебра", cs: "Zebra", tr: "Zebra", zh: "斑马纹", "zh-TW": "斑馬紋", ja: "ゼブラ", ko: "얼룩말 줄무늬", ar: "خطوط الحمار الوحشي" }, icon: "<path d=\"M4 4h16v16H4z\"/><path d=\"M4 9c5-3 11 3 16 0M4 14c5-3 11 3 16 0\" stroke-width=\"2.2\"/>" },
        { label: { fr: "Dépouille", en: "Draft", de: "Formschräge", es: "Desmoldeo", it: "Sformo", pt: "Ângulo de saída", pl: "Pochylenie", ru: "Уклон", cs: "Úkos", tr: "Kalıp açısı", zh: "拔模", "zh-TW": "拔模", ja: "抜き勾配", ko: "구배", ar: "زاوية السحب" }, icon: "<path d=\"M6 20 9 4h6l3 16z\"/><path d=\"M12 2v6m-2-2 2-2 2 2\"/>" },
        { label: { fr: "Courbure", en: "Curvature", de: "Krümmung", es: "Curvatura", it: "Curvatura", pt: "Curvatura", pl: "Krzywizna", ru: "Кривизна", cs: "Křivost", tr: "Eğrilik", zh: "曲率", "zh-TW": "曲率", ja: "曲率", ko: "곡률", ar: "الانحناء" }, icon: "<path d=\"M3 18c4-12 14-12 18 0\"/><path d=\"M12 7v4\" /><circle cx=\"12\" cy=\"13\" r=\"2\"/>" },
        { label: { fr: "Continuité", en: "Continuity", de: "Stetigkeit", es: "Continuidad", it: "Continuità", pt: "Continuidade", pl: "Ciągłość", ru: "Непрерывность", cs: "Spojitost", tr: "Süreklilik", zh: "连续性", "zh-TW": "連續性", ja: "連続性", ko: "연속성", ar: "الاستمرارية" }, icon: "<path d=\"M3 17h8c4 0 6-4 10-10\"/><circle cx=\"11\" cy=\"17\" r=\"2\"/>" },
      ],
    },
  ],
  plm: [
    {
      label: { fr: "Coffre", en: "Vault", de: "Tresor", es: "Almacén", it: "Archivio", pt: "Cofre", pl: "Sejf", ru: "Хранилище", cs: "Trezor", tr: "Kasa", zh: "库", "zh-TW": "庫", ja: "保管庫", ko: "보관소", ar: "الخزنة" },
      buttons: [
        { label: { fr: "Mettre sous coffre", en: "Add to vault", de: "In den Tresor", es: "Poner en el almacén", it: "Metti in archivio", pt: "Colocar no cofre", pl: "Dodaj do sejfu", ru: "Поместить в хранилище", cs: "Vložit do trezoru", tr: "Kasaya ekle", zh: "放入库", "zh-TW": "放入庫", ja: "保管庫に追加", ko: "보관소에 추가", ar: "وضع في الخزنة" }, icon: "<rect x=\"3\" y=\"10\" width=\"18\" height=\"10\" rx=\"1.5\"/><path d=\"M8 14h8\"/><path d=\"M12 3v6m-3-3 3 3 3-3\"/>" },
        { label: { fr: "Réserver et ouvrir", en: "Check out and open", de: "Auschecken und öffnen", es: "Reservar y abrir", it: "Prenota e apri", pt: "Reservar e abrir", pl: "Zarezerwuj i otwórz", ru: "Зарезервировать и открыть", cs: "Rezervovat a otevřít", tr: "Rezerve et ve aç", zh: "检出并打开", "zh-TW": "簽出並開啟", ja: "チェックアウトして開く", ko: "체크아웃 후 열기", ar: "حجز وفتح" }, icon: "<rect x=\"5\" y=\"11\" width=\"14\" height=\"10\" rx=\"1.5\"/><path d=\"M8 11V7a4 4 0 0 1 7.5-2\"/><circle cx=\"12\" cy=\"16\" r=\"1.2\"/>" },
        { label: { fr: "Enregistrer une itération", en: "Save an iteration", de: "Iteration speichern", es: "Guardar una iteración", it: "Salva un'iterazione", pt: "Salvar uma iteração", pl: "Zapisz iterację", ru: "Сохранить итерацию", cs: "Uložit iteraci", tr: "Yineleme kaydet", zh: "保存迭代", "zh-TW": "儲存迭代", ja: "イテレーションを保存", ko: "반복본 저장", ar: "حفظ تكرار" }, icon: "<path d=\"M5 4h11l3 3v13H5z\"/><path d=\"M8 4v5h7V4\"/><path d=\"M9 17a3 3 0 1 0 1-3.5M9 12.5v1.5h1.5\"/>" },
        { label: { fr: "Restituer", en: "Check in", de: "Einchecken", es: "Devolver", it: "Restituisci", pt: "Devolver", pl: "Zwróć", ru: "Вернуть", cs: "Vrátit", tr: "Teslim et", zh: "检入", "zh-TW": "簽入", ja: "チェックイン", ko: "체크인", ar: "إعادة" }, icon: "<rect x=\"5\" y=\"11\" width=\"14\" height=\"10\" rx=\"1.5\"/><path d=\"M8 11V7a4 4 0 0 1 8 0v4\"/><path d=\"m9.5 16 2 2 3-3.5\"/>" },
        { label: { fr: "Annuler la réservation", en: "Undo check-out", de: "Auschecken rückgängig", es: "Anular la reserva", it: "Annulla la prenotazione", pt: "Cancelar a reserva", pl: "Anuluj rezerwację", ru: "Отменить резервирование", cs: "Zrušit rezervaci", tr: "Rezervasyonu iptal et", zh: "撤销检出", "zh-TW": "取消簽出", ja: "チェックアウトを取り消す", ko: "체크아웃 취소", ar: "إلغاء الحجز" }, icon: "<rect x=\"5\" y=\"11\" width=\"14\" height=\"10\" rx=\"1.5\"/><path d=\"M8 11V7a4 4 0 0 1 8 0\"/><path d=\"M14 14l-4 4M10 14l4 4\"/>" },
      ],
    },
    {
      label: { fr: "État", en: "State", de: "Status", es: "Estado", it: "Stato", pt: "Estado", pl: "Stan", ru: "Состояние", cs: "Stav", tr: "Durum", zh: "状态", "zh-TW": "狀態", ja: "状態", ko: "상태", ar: "الحالة" },
      buttons: [
        { label: { fr: "Soumettre à validation", en: "Submit for review", de: "Zur Prüfung einreichen", es: "Enviar a revisión", it: "Invia in verifica", pt: "Enviar para validação", pl: "Wyślij do weryfikacji", ru: "Отправить на проверку", cs: "Odeslat ke kontrole", tr: "İncelemeye gönder", zh: "提交审核", "zh-TW": "送交審查", ja: "レビューに提出", ko: "검토 요청", ar: "إرسال للمراجعة" }, icon: "<path d=\"M3 11 21 4l-7 17-3-7z\"/><path d=\"m11 14 10-10\"/>" },
        { label: { fr: "Approuver", en: "Approve", de: "Genehmigen", es: "Aprobar", it: "Approva", pt: "Aprovar", pl: "Zatwierdź", ru: "Согласовать", cs: "Schválit", tr: "Onayla", zh: "批准", "zh-TW": "核准", ja: "承認", ko: "승인", ar: "اعتماد" }, icon: "<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"m8 12 3 3 5-6\"/>" },
        { label: { fr: "Nouvelle révision", en: "New revision", de: "Neue Revision", es: "Nueva revisión", it: "Nuova revisione", pt: "Nova revisão", pl: "Nowa rewizja", ru: "Новая ревизия", cs: "Nová revize", tr: "Yeni revizyon", zh: "新版本", "zh-TW": "新版次", ja: "新しい改訂", ko: "새 개정", ar: "مراجعة جديدة" }, icon: "<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M15 3v4h4\"/><path d=\"M9.5 15.5h6M12.5 12.5v6\"/>" },
        { label: { fr: "Rendre obsolète", en: "Make obsolete", de: "Als veraltet kennzeichnen", es: "Marcar como obsoleto", it: "Rendi obsoleto", pt: "Tornar obsoleto", pl: "Wycofaj", ru: "Аннулировать", cs: "Označit jako zastaralé", tr: "Geçersiz kıl", zh: "作废", "zh-TW": "作廢", ja: "廃止にする", ko: "폐기", ar: "جعله ملغى" }, icon: "<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M15 3v4h4\"/><path d=\"m9 11 7 7M16 11l-7 7\"/>" },
      ],
    },
    {
      label: { fr: "Modifications", en: "Changes", de: "Änderungen", es: "Cambios", it: "Modifiche", pt: "Alterações", pl: "Zmiany", ru: "Изменения", cs: "Změny", tr: "Değişiklikler", zh: "变更", "zh-TW": "變更", ja: "変更", ko: "변경", ar: "التغييرات" },
      buttons: [
        { label: { fr: "Demande de modification (ECR)", en: "Change request (ECR)", de: "Änderungsantrag (ECR)", es: "Solicitud de cambio (ECR)", it: "Richiesta di modifica (ECR)", pt: "Pedido de alteração (ECR)", pl: "Wniosek o zmianę (ECR)", ru: "Запрос на изменение (ECR)", cs: "Žádost o změnu (ECR)", tr: "Değişiklik talebi (ECR)", zh: "变更申请（ECR）", "zh-TW": "變更申請（ECR）", ja: "変更要求（ECR）", ko: "변경 요청(ECR)", ar: "طلب تغيير (ECR)" }, icon: "<path d=\"M4 5h16v11H9l-5 4z\"/><path d=\"M12 8v3.5M12 13.5v.5\"/>" },
        { label: { fr: "Ordre de modification (ECO)", en: "Change order (ECO)", de: "Änderungsauftrag (ECO)", es: "Orden de cambio (ECO)", it: "Ordine di modifica (ECO)", pt: "Ordem de alteração (ECO)", pl: "Polecenie zmiany (ECO)", ru: "Извещение об изменении (ECO)", cs: "Příkaz ke změně (ECO)", tr: "Değişiklik emri (ECO)", zh: "变更单（ECO）", "zh-TW": "變更通知（ECO）", ja: "変更指示（ECO）", ko: "변경 지시(ECO)", ar: "أمر تغيير (ECO)" }, icon: "<path d=\"M7 3h10v18H7z\"/><path d=\"M10 3v2h4V3\"/><path d=\"m9.5 13 2 2 3.5-4\"/>" },
      ],
    },
    {
      label: { fr: "Articles", en: "Items", de: "Artikel", es: "Artículos", it: "Articoli", pt: "Itens", pl: "Pozycje", ru: "Объекты", cs: "Položky", tr: "Öğeler", zh: "项目", "zh-TW": "項目", ja: "アイテム", ko: "품목", ar: "العناصر" },
      buttons: [
        { label: { fr: "Nomenclature", en: "Bill of materials", de: "Stückliste", es: "Lista de materiales", it: "Distinta base", pt: "Lista de materiais", pl: "Zestawienie materiałów", ru: "Спецификация", cs: "Kusovník", tr: "Malzeme listesi", zh: "物料清单", "zh-TW": "材料表", ja: "部品表", ko: "자재 명세서", ar: "قائمة المواد" }, icon: "<path d=\"M4 5h3M4 12h3M4 19h3\"/><path d=\"M10 5h10M10 12h10M10 19h10\"/>" },
        { label: { fr: "Cas d'emploi", en: "Where used", de: "Verwendungsnachweis", es: "Dónde se usa", it: "Dove usato", pt: "Onde é usado", pl: "Gdzie użyto", ru: "Где используется", cs: "Kde použito", tr: "Kullanıldığı yerler", zh: "使用位置", "zh-TW": "使用位置", ja: "使用先", ko: "사용처", ar: "أماكن الاستخدام" }, icon: "<rect x=\"9\" y=\"3\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"2.5\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"15.5\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><path d=\"M12 8v4M5.5 16v-4h13v4\"/>" },
        { label: { fr: "Dossier de fabrication…", en: "Fabrication pack…", de: "Fertigungspaket…", es: "Dossier de fabricación…", it: "Fascicolo di produzione…", pt: "Dossiê de fabricação…", pl: "Teczka produkcyjna…", ru: "Комплект для производства…", cs: "Výrobní dokumentace…", tr: "Üretim dosyası…", zh: "生产资料包…", "zh-TW": "生產資料包…", ja: "製造用パッケージ…", ko: "제작 패키지…", ar: "ملف التصنيع…" }, icon: "<path d=\"M3 8 12 4l9 4v9l-9 4-9-4z\"/><path d=\"m3 8 9 4 9-4M12 12v9\"/>" },
        { label: { fr: "Journal", en: "Audit trail", de: "Protokoll", es: "Registro", it: "Registro", pt: "Registro", pl: "Dziennik", ru: "Журнал", cs: "Deník", tr: "Günlük", zh: "日志", "zh-TW": "日誌", ja: "履歴", ko: "기록", ar: "السجل" }, icon: "<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"M12 7v5l3.5 2\"/>" },
      ],
    },
  ],
};
