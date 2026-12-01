# GOLD FIRST 統合アプリ移行設計

作成日: 2026-12-01  
対象: happysugar-system/gf-mypage-demo / happysugar-system/gf-ledger  
Supabase調査対象: tgxrnrqxafytyqfwwsag（表示名 goldfirst-tokyo-test）  
方針: **全機能統合型を目標に、既存GAS・Supabase・GitHubの実装を最大限再利用する。**

> この文書は移行設計のみ。既存の本番GAS、Supabaseのテーブル・Secrets・Edge Functions、公開画面、Googleスプレッドシートのデータは変更していない。

## 1. 現状確認（2026-12-01時点）

### GitHub
- gf-mypage-demo の default branch は main。
- main/index.html はドライバーマイページ用の単一HTML。メールOTP、本人確認申請、申請状態表示を実装。
- ブラウザ側にはSupabase URLとPublishable Keyを使用。service_role/secret keyを置かない方針がコメントにも記載されている。
- gas/ には少なくとも157〜163番のプロフィール同期・管理者変更追跡関連ファイルがある。
- supabase/functions/ ディレクトリが存在する。
- review/driver-mypage-nov25 ブランチが確認できた。
- gf-ledger は別リポジトリで、車両台帳・実績管理ロジックの資産として扱う。

### Supabase
- Project ID: tgxrnrqxafytyqfwwsag
- 表示名: goldfirst-tokyo-test
- 状態: ACTIVE_HEALTHY
- Region: ap-northeast-1
- 調査したpublicテーブルはすべてRLS有効。
- 車両関連に gf_vehicles（調査時208行）、ドライバー・マイページ関連、書類・アップロード関連、LINE連携、納車・予定関連のテーブルがある。
- gf_accident_cases_test、gf_accident_tasks_test、gf_accident_history_test、gf_accident_documents_test は確認できたが、名前の通り検証用。これらを本番事故管理テーブルとみなさない。
- Edge Functionsは複数稼働中。例: gf-mobile-vehicles-read、gf3-mobile-management-review、gf-fast-upload-prod、gf-monthly-delivery-review、gf-vehicle-progress-admin。
- Edge Functionsの verify_jwt=false は一律に安全・危険と判断しない。関数内でBearer検証、スタッフ権限確認、HMAC署名などを行うものがあるため、全関数の入口認証を個別監査する。
- gf-fast-upload-prod は一覧上ACTIVEだが、取得したソース先頭コメントにNOT DEPLOYEDとある。実運用経路として使う前に実際のデプロイ版・呼び出し経路を照合する。

### 現状に関する重要な未確定事項
1. goldfirst-tokyo-test が今後の本番接続先として正しいか、別の本番Supabaseプロジェクトがあるか。
2. 現在のGitHub Pages公開URLと、実運用で使うスタッフ画面・ドライバー画面の最終入口。
3. GASの全プロジェクト・デプロイURL・Script Properties・トリガーと、GitHubに保管されたGASソースの一致状況。
4. 事故管理の本番テーブル・本番受付経路・権限設計。
5. 勤怠機能をGOLD FIRST統合アプリに含める範囲（既存の勤怠システムを別アプリとして連携するか、統合画面に組み込むか）。

## 2. 目標アーキテクチャ

```
スマホ / PC
  |
  v
GitHub Pages: GOLD FIRST 統合フロントエンド
  |-- ログイン・権限別ホーム
  |-- スタッフ管理画面
  |-- ドライバーマイページ
  |-- 車両・ドライバー・書類・事故・予定・納車
  |
  v
Supabase Auth + Edge Functions（業務API境界）
  |-- JWT検証
  |-- staff / driver / owner の権限判定
  |-- 入力検証・監査ログ・二重実行防止
  |-- Gemini OCRのサーバー側呼び出し
  |-- Storageの短期署名URL・非公開ファイル管理
  |
  +---- Supabase Postgres（認証・申請・キュー・履歴・画面用データ）
  |
  +---- GAS Bridge（HMAC署名・nonce・時刻・操作許可リスト）
          |-- 正本Googleスプレッドシート
          |-- Drive / Calendar
          |-- 既存の車両予定・実績・取消ロジック
          |-- LINE受付との連携
```

### 責務分担
- **GitHub Pages**: 表示とユーザー操作。秘密鍵、Googleサービスアカウント、Gemini APIキー、service_roleキーを持たない。
- **Supabase Auth**: ログインとセッション管理。
- **Supabase Edge Functions**: 全業務操作の認証・認可・入力検証・監査・サーバー間通信。
- **Supabase Postgres**: マイページ申請、権限、同期キュー、書類受付状態、業務履歴、画面用の読み取りモデル。
- **GAS**: Google Sheets/Drive/Calendarに依存する既存ロジックを当面維持するアダプター。移行済みの機能だけ段階的に置き換える。
- **Google Sheets**: 車両台帳の正本として指定されている現行運用を維持。Supabaseへの正本移行は別途データ照合・切替計画を承認してから行う。

## 3. 統合アプリの画面構成

ログイン後、権限に応じてメニューを表示する。スタッフ用とドライバー用の機能を同じアプリの中で分離する。

### スタッフ画面
1. ダッシュボード（要対応件数、未処理受付、事故・書類・納車の通知）
2. 車両管理（検索、詳細、ステータス、車両Drive）
3. ドライバー管理（マスター、本人確認、連絡先、過去使用者）
4. 受付管理（車両依頼、代車依頼、名変待ち、受付履歴）
5. 車両割当・返却・取消
6. 予定・カレンダー（車検、代車、返却、納車予定）
7. 書類管理（免許証、住民票、車検証、記録事項、再提出・承認）
8. AI読み取り（免許証・車検証・記録事項のプレビューと確認）
9. 事故管理（受付、対応タスク、履歴、写真・書類）
10. 月別納車管理
11. スタッフ権限・監査ログ
12. 設定・接続状態

### ドライバー画面
1. マイページ・申込状況
2. 車両情報（本人に開示可能な範囲のみ）
3. 書類提出・再提出
4. 通知
5. 連絡先変更申請
6. 車両依頼・代車依頼等のLINE導線

スタッフ用データをドライバー向けAPIで返さない。画面で隠すだけの制御は禁止し、API側で返却項目と対象レコードを制限する。

## 4. 既存GASの再利用方針

| 既存コード・機能 | 移行方針 |
|---|---|
| 85 免許証氏名読取 | プロンプト、JSONスキーマ、表裏の向き判定、角度変換を仕様として再利用。Gemini呼び出しはEdge Functionへ移す。現行GASは切替完了まで保持。 |
| 89 車検証AI読取 | 読取項目・出力仕様を再利用し、Edge Function化を検討。 |
| 90 車検更新AI確認 | プレビュー→本人/スタッフ確認→確定の業務フローを再利用。台帳・予定・Drive更新は当面GAS Bridge経由。 |
| 42 実績日付取消 | 既存24/26番の取消処理との依存を維持。トランザクション・履歴整合の代替が完成するまでGAS側に残す。 |
| 43 代車開始救済 | 管理者専用の復旧手順としてGASに残す。一般画面から実行させない。 |
| 45 LINE代車予定連携 | LINE受付と既存40番予定登録の橋渡しとして残す。二重予定防止を維持。 |
| 50 Drive管理 | DriveAppを使うためGAS側に残す。Edge Functionから署名付きの限定操作として呼ぶ。 |
| 90 毎日バックアップ | GASトリガーで継続。バックアップ先・保持期間を管理対象にする。 |
| 96 ステータス色分け | スプレッドシートの表示機能としてGAS/シート側に残す。アプリ側にも同じステータス凡例を実装。 |
| 157 LINEプロフィール同期 | 現在のキュー・ACK方式を維持。同期完了確認後にEdge Function/Queueへ置換する。 |
| GF201 使用者履歴計算 | 純粋関数としてユニットテストを作り、共通ロジックとしてTypeScriptへ移植可能。現行GAS関数は削除しない。 |
| GF120〜124等の読み取り専用診断 | 運用・監査ツールとして保管。一般利用者画面には接続しない。 |
| 旧トリガー削除・移行用コード | 移行結果を確認してから整理。条件付き書式などシートに残る設定はコード削除と区別する。 |

**原則: 既存GASをすぐ削除しない。** 新APIと既存GASの結果が一致し、二重実行・再試行・取消・復元まで確認した機能だけ置き換える。

## 5. APIの設計ルール

画面からGASの任意関数名を指定させない。Edge Functionは許可された業務操作だけ受け付ける。

例:
- GET /staff/vehicles: スタッフ権限で車両一覧を取得
- GET /staff/vehicles/:id: 車両詳細を取得
- POST /staff/vehicle-assignment/preview: 割当候補と整合性を確認
- POST /staff/vehicle-assignment/confirm: 確認済み割当を実行
- POST /staff/actuals/cancel: 実績取消を実行
- POST /documents/license/ocr: 免許証OCR
- POST /documents/vehicle-registration/ocr: 車検証OCR
- POST /staff/accidents/:id/tasks: 事故対応タスク更新
- GET /staff/deliveries/month: 月別納車集計
- POST /staff/deliveries/complete: 納車完了

上記は設計上の論理API名であり、現時点でデプロイ済みのURLではない。

書き込み系は共通して以下を実装する。
- Supabase AuthのユーザーID検証
- サーバー側のスタッフ/ドライバー権限確認
- 操作ごとの許可リストと入力スキーマ
- idempotency key / request IDによる二重実行防止
- 楽観ロックまたはDBトランザクションによる競合防止
- before/after履歴とactor記録
- 失敗時の状態（retry / review / failed）と再試行上限
- no-store、CORSの許可オリジン限定
- 個人情報・秘密値をログへ出さない

## 6. AI画像読み取りの移行設計

1. ブラウザで画像を選択・撮影。プレビューと向き補正を表示。
2. 認証済みEdge Functionへ画像を送る。サイズ・MIME・マジックバイトを検証。
3. 必要なら非公開Supabase Storageへ一時保存し、処理IDを発行。
4. Edge FunctionからGemini APIを呼び出す。APIキーはSupabase Secretsで管理。
5. 85番の氏名・表裏方向判定と角度変換の仕様を維持。車検証・記録事項も項目ごとのスキーマを定義。
6. 読取結果を画面に表示し、利用者/スタッフが修正・承認するまで台帳を更新しない。
7. 確定後に既存GAS BridgeでDrive・台帳・予定を更新する。
8. Drive保存・台帳反映が確認できるまで一時ファイルを削除しない。失敗は再試行キューへ送る。

現行85番のモデル名 gemini-3.8-flash は、モデル一覧・実際のAPI応答で利用可否を確認してから移行先設定に採用する。モデル名を前提として固定しない。

## 7. データの正本・同期ルール

移行中はデータごとに正本を一つに定める。

| データ | 移行中の正本 | Supabaseの役割 |
|---|---|---|
| 車両台帳 | Googleスプレッドシート | 読み取りキャッシュ・同期状態 |
| ドライバーマスター | Googleスプレッドシート | 認証ID連携・検索用情報・同期キュー |
| 車両実績・履歴 | 現行GASの実績履歴 | 画面用状態・操作要求・監査/同期 |
| LINE受付 | LINE受付ブック/既存受付処理 | 受付連携・ID対応・同期キュー |
| マイページ認証 | Supabase Auth | 認証・本人とDriverIDの安全な紐付け |
| マイページ申請 | Supabase | 申請・承認状態 |
| 書類バイナリ | Drive（現行保存）または承認済みの非公開Storage | 一時保管・処理状態・保存先参照 |
| 事故管理 | 本番化の承認後に定義する | 現在の *_test テーブルは検証専用 |

将来、車両台帳をSupabaseへ正本移行する場合は、全件バックフィル、件数/ID/列別指紋、差分同期、二重書込期間、切戻し条件を別計画で実施する。

## 8. 移行フェーズ

### Phase 0 — 棚卸し・安全基準（最初に実施）
- GitHubの対象ブランチ、デプロイURL、実装済み画面を固定。
- Supabaseプロジェクトの本番/検証の位置づけを確認。
- Edge Functionsの認証・権限・CORS・Secrets参照を監査。
- GAS各プロジェクトのソース、トリガー、Script Properties、デプロイ先を対応表にする。
- 車両台帳・実績履歴の正本とデータ指紋を保存。
- 本番への書き込みやデプロイは行わない。

### Phase 1 — 統合アプリの共通土台
- ログイン後のロール判定（owner / staff / driver）。
- 共通ヘッダー、メニュー、画面ルーティング、通知、エラー表示。
- スタッフ画面とドライバー画面を同じアプリ内で安全に分離。
- 既存マイページのOTP/本人確認フローを維持。

### Phase 2 — 読み取り画面
- 車両一覧・検索・詳細。
- ドライバー一覧・詳細。
- 申込・名変待ち・車両進捗。
- 月別納車・予定。
- すべて既存の読み取りAPIを再利用し、権限と返却列を確認。

### Phase 3 — 書類・AI
- 免許証・車検証・記録事項の画像アップロード。
- OCRプレビュー、手修正、確定。
- Driveフォルダと既存保存処理への接続。
- 失敗時再試行、二重保存防止、削除タイミングの検証。

### Phase 4 — 業務書き込み
- 車両依頼・代車依頼・割当・返却・取消。
- 名義変更、実績日付変更、車検更新。
- 競合防止、履歴、冪等性、再試行。
- 既存GASと新APIの結果を検証環境で比較。

### Phase 5 — 事故・通知・管理
- 事故管理の本番テーブルと権限を新規設計または既存設計から分離。
- 事故対応タスク・履歴・書類・通知を接続。
- スタッフ権限・操作監査。
- 勤怠は既存システムとの連携範囲を決めてから統合メニューに追加。

### Phase 6 — 本番切替
- 機能単位で切替承認。
- 旧画面と新画面を並行稼働。
- データ照合、利用者テスト、ロールバック確認。
- 切替後も旧GASは一定期間保持。
- 全機能の安定稼働を確認後に旧画面・旧コードを整理。

## 9. 本番切替の合格条件

- 車両・DriverID・受付IDの一意性が維持される。
- 既存の台帳行数・ID・主要列の指紋が一致する。
- 1操作で二重登録・二重割当・二重実績が発生しない。
- 取消・再割当・返却・再試行・復元が検証済み。
- ドライバーが他人の情報やスタッフ専用情報を取得できない。
- 免許証・住民票・事故書類が非公開で保存され、権限外アクセスができない。
- Gemini APIキー、HMAC秘密値、service_roleキーがブラウザ・公開GitHubに存在しない。
- Edge Functionsの全入口でJWTまたは適切な署名認証と業務権限を検証する。
- Google Sheets / Drive / Calendarの失敗時に処理状態が追跡でき、再実行しても重複しない。
- 本番切替・データ移行・旧機能停止のそれぞれに明示的な承認がある。

## 10. 最初に着手する作業

1. goldfirst-tokyo-test が本番接続先か検証用かを確定する。
2. gf-mypage-demo/main と review/driver-mypage-nov25 の差分を確認し、現在の作業基準ブランチを選ぶ。
3. gf-ledger の車両台帳・実績・GAS Bridgeの最新ブランチと接続仕様を照合する。
4. Supabase Edge Functions全件の verify_jwt、関数内JWT検証、スタッフ権限、CORS、Secrets、書き込み対象を棚卸しする。
5. 共通アプリの画面骨格とAPI契約を設計し、最初は読み取り専用で接続する。

**この設計ブランチでは、上記の棚卸し・設計文書だけを追加する。既存画面・Edge Functions・DB・GAS・本番データの変更は行わない。**


## 11. 本番Supabase採用決定と追加監査（2026-12-01）

### 採用決定
利用者の明示決定により、Project ID `tgxrnrqxafytyqfwwsag`（表示名 `goldfirst-tokyo-test`）をGOLD FIRST統合アプリの**最終本番Supabaseプロジェクト**として採用する。別プロジェクトへの移行は前提としない。

ただし、プロジェクト名に `test` が含まれること、同一DB内に本番系と検証系のテーブルが共存することは事実として記録する。採用決定は「全データ・全テーブルを直ちに本番公開してよい」という意味ではない。公開前に業務データと検証データを分離し、権限・API・Storage・Auth設定を本番基準へ整える。

### DBの混在状況（テーブル定義・行数の調査結果）
同一プロジェクト内で以下を確認した。

| 用途 | テーブル | 調査時の行数 |
|---|---|---:|
| 車両データ | gf_vehicles | 208 |
| 車両検証データ | gf_vehicles_test | 210（list_tables表示） |
| ドライバー照合 | gf_driver_match_master_prod | 180 |
| ドライバー照合（別系統） | gf_driver_match_master | 168 |
| マイページ申込 | gf_mypage_applications_prod | 28 |
| マイページ申込（別系統） | gf_mypage_applications | 14 |
| 事故検証 | gf_accident_cases_test | 1 |
| 事故タスク検証 | gf_accident_tasks_test | 12 |
| 事故履歴検証 | gf_accident_history_test | 14 |
| 事故書類検証 | gf_accident_documents_test | 0 |

注: 件数は調査時点の管理API表示値であり、移行時の固定値や保証値ではない。SQLのreltuplesは一部テーブルで未ANALYZEのため推定不能（-1）。データをコピー・削除・統合する前にCOUNT(*)、主キー、重複、内容の照合が必要。

### RLS・権限監査で見つかった優先課題
- publicテーブルは調査対象すべてRLS有効だが、Supabase Security Advisorは「RLS enabled, no policy」を48件報告した。RLSが有効でもポリシーがない場合、通常のanon/authenticated経由アクセスは拒否される設計になり得る一方、service_role等のサーバー権限経由のアクセスは別途監査が必要。テーブルごとのGRANTとEdge Functionの認証・認可を一緒に確認する。
- gf_vehicles、gf_driver_match_master_prod、gf_mypage_applications_prod等、RLS有効かつポリシーなしのテーブルが存在する。現状のEdge Functionはservice_roleでアクセスするものがあるため、関数内のJWT検証・スタッフ権限確認・返却列制限が必須。
- Security AdvisorはSECURITY DEFINER RPCのうち、gf_mypage_claim_existing_verified_email、gf_mypage_contact_for_current_user、gf_mypage_vehicle_summary_for_current_user、gf_staff_access_self、rls_auto_enable などについてauthenticatedから実行可能と報告した。これは直ちに脆弱性を意味しないが、関数本文・search_path固定・呼出権限・返却情報・副作用を個別確認する。特にrls_auto_enableは用途と実行権限を優先確認する。
- AuthのLeaked Password Protectionが無効とのWARNを確認。最終本番公開前に有効化を検討する。
- Performance Advisorは外部キーの未インデックス5件、RLSポリシー内auth関数の行ごと再評価3件、複数許可ポリシー1件等をINFO/WARNとして報告。安全な権限修正を優先し、性能修正はクエリ影響を確認して別途対応する。

Advisorの「RLS enabled no policy」件数には、検証用テーブルやservice_role専用テーブルも含まれる。全48件に一律の公開SELECT/INSERTポリシーを追加してはならない。必要な操作を特定し、最小権限を維持する。

### GitHubブランチ差分
`gf-mypage-demo/main` と `review/driver-mypage-nov25` は単純な前後関係ではない。比較結果は `review/driver-mypage-nov25` がmainより115コミット先行、main側も6コミット先行で、分岐（diverged）。レビュー側には書類再提出・承認、月別納車、GAS Bridge、Supabase Function、テスト等の追加ファイルが含まれる。

したがって、レビュー枝をそのままmainへマージしたり、mainをレビュー枝で上書きしてはならない。ファイル単位で本番接続先・関数名・GASルート・実デプロイ版を照合し、統合アプリの実装基準を決める。今回作成した設計ブランチはmain起点のまま保持し、次の実装ブランチはこの差分監査後に選ぶ。

### 次の作業順（更新）
1. **DBアクセス監査**: publicテーブルのRLS、ポリシー、GRANT、Edge Function service_role利用箇所を一覧化。テーブル単位で用途・正本・利用者・許可操作を記録。
2. **本番/検証データの境界**: *_test、*_review、*_stage、*_demo、*_prod、接尾辞なしテーブルを分類。件数・主キー・重複・参照関係を照合。既存データは削除しない。
3. **Edge Functions監査**: 全関数についてverify_jwt、関数内Bearer検証、Origin、スタッフ/ドライバー権限、service_role利用、入力上限、idempotency、書き込み対象を記録。verify_jwt=falseでも独自認証があるかをソースで確認。
4. **GitHub差分統合**: mainとreview枝の追加コードを機能別に比較。競合解消後の統合基準ブランチを決定。
5. **読み取り専用の統合ホーム**: 認証済みスタッフ向けのメニュー枠と、既存読み取りAPIの接続から始める。書き込み・本番デプロイは別途承認。
6. **本番事故管理**: *_testテーブルを直接本番利用せず、実際の事故受付レコード構造・タスク仕様・添付ファイルの保存先を確定してから本番用スキーマを設計する。

**追加監査後も、DB変更・RLS変更・Secrets変更・Edge Function再デプロイ・GAS本番変更・データ削除/移動は未実施。**


## 12. 追加セキュリティ監査（関数定義・権限・テーブル分類）

### テーブル分類
publicスキーマのベーステーブルを分類したところ、合計57テーブルだった。

| 分類 | 件数 | RLS有効 |
|---|---:|---:|
| *_test | 20 | 20 |
| *_review | 3 | 3 |
| *_demo | 1 | 1 |
| *_prod | 6 | 6 |
| 接尾辞なし | 27 | 27 |

RLS有効は全57件。接尾辞なし＝本番確定ではない。テーブルの作成経緯、実際のデータ、利用関数、書き込み元を確認して本番用途を確定する。

### Security Advisorの具体的な結果
- RLS enabled no policy: 48件（INFO）
- anonから実行可能なSECURITY DEFINER関数: 1件（WARN）— public.rls_auto_enable()
- authenticatedから実行可能なSECURITY DEFINER関数: 10件（WARN）
- Auth leaked password protection disabled: 1件（WARN）

`rls_auto_enable()` は public スキーマの新規テーブルにRLSを有効化するevent trigger関数で、関数定義は `search_path = pg_catalog` に固定されていた。DB権限照会ではanon_execute=true、authenticated_execute=true。イベントトリガー用関数のため通常RPCからの実行可否と実害は追加確認が必要だが、公開ロールにEXECUTEが付いている状態は最小権限原則に合わない。関数を削除せず、イベントトリガーとの紐付けを確認した上で、PUBLIC/anon/authenticatedからの不要なEXECUTE権限をREVOKEする案を優先レビューする。**現時点では権限変更していない。**

authenticated実行可能なSECURITY DEFINER関数のうち、次を本文確認した。
- `gf153_find_driver_candidates`: `gf_mypage_admins` による管理者確認、search_path空固定、氏名一致候補の上限20件。
- `gf153_review_registration`: 管理者確認、申請行FOR UPDATE、氏名・電話番号・DriverID・既存リンク重複を確認して承認。search_path空固定。
- `gf_accident_action_test` / `gf_accident_read_test` / `gf_accident_update_test`: 固定の検証用受付ID、固定のテストユーザーUUID、*_testテーブルを参照する検証専用RPC。統合アプリの本番事故APIとして使用禁止。
- 他のSECURITY DEFINER関数も含め、残りの定義・実行権限・search_path・副作用・返却情報を全件レビューする。

### 重要な運用判断
- *_test / *_review / *_demo のテーブルと関数を本番メニューから呼び出さない。
- *_prodテーブルも、名称だけを根拠に公開しない。関数の認証・認可とGRANTを確認する。
- service_roleキーはRLSを迂回するため、service_roleを使うEdge Functionは全てユーザーJWTを検証し、業務ロールをサーバー側で判定する。
- RLS no policyの48件に一律ポリシーを付けない。anon/authenticatedに直接触らせない設計なら、RLSを維持しservice_role経由の関数だけに限定する。
- Authの漏洩パスワード保護は本番公開前に有効化する。既存利用者のログインへの影響を確認してから設定変更する。

### 現段階で変更していないもの
DBテーブル、RLS、GRANT、RPC、Auth設定、Storage、Secrets、Edge Functions、GAS、GitHub Pagesの本番公開先は変更していない。調査はカタログ・管理API・Security/Performance Advisorの読み取りのみ。


## 13. 既存トップ画面・スタッフログインの再利用（2026-12-01追加）

追加調査により、GOLD FIRSTのスタッフ用統合入口は `gf-ledger` に既に存在することを確認した。新しいトップ画面をゼロから作らず、これを統合アプリの正規入口として拡張する。

### 正規入口
- `happysugar-system/gf-ledger/index.html`: 「GOLD FIRST 業務システム」のトップ画面。メール認証済みユーザーを取得し、`gf_staff_access_self` でスタッフ権限を確認してから表示するfail-closedのガードがある。
- `happysugar-system/gf-ledger/portal/index.html`: スタッフ用OTPログイン。ログイン後に `gf_staff_access_self` を確認し、権限がある場合だけトップ画面へ遷移する。
- `happysugar-system/gf-mypage-demo/index.html`: ドライバー向けメールOTP・本人確認申請・本人の申込状況を扱う画面。スタッフトップの置き換え対象ではなく、ドライバー領域として維持する。
- 3画面とも同じ最終本番Supabase project ID `tgxrnrqxafytyqfwwsag` とPublishable Keyを参照していることをコードで確認した。Publishable Keyは公開用途のキーであり、秘密キーではない。

### 現在のスタッフトップメニュー（gf-ledger/main/index.html）
- 車両・ドライバー管理（現行GAS Web Appへ遷移）
- 車両進捗・納車日管理
- 月別納車管理
- 勤怠・シフト管理（既存GAS Web App）
- LINE受付管理
- 法人管理・担当者管理
- 最高管理者専用のスタッフ・権限管理（条件付き表示）

トップ画面には既に共通ログイン、通知バッジ、スタッフ権限チェック、ログアウトがある。今後の「統合」はこの入口に既存モジュールを整理して集約し、個別画面の認証を二重化しない方針とする。各モジュールはAPI側でも権限確認を続ける。

### 既存スタッフ画面の扱い
`gf-ledger/main/vehicle-driver-management-integration-live-test.html` は、画面上に「統合検証版：実保存は TEST-001 のみ。その他は従来のサンプル」と明示されている。見た目・コンポーネントの参考にはできるが、車両全件の本番管理画面としてそのまま入口にしない。実際の車両・ドライバー管理メニューは既存GAS Web Appへ遷移するため、移行時はその稼働GASの機能と最新ソースを照合する。

### 月別納車管理
`integrations/monthly-delivery/monthly-delivery-panel.js` は、既存スタッフ認証済みのデータ取得関数を受け取って動作するコンポーネントとして再利用候補。READMEでは既存車両・ドライバー管理HTML内部への組込みを想定し、認証なしGAS公開APIを禁止している。月別納車Edge Functionはスタッフ権限を検証し、読み取りは台帳・実績履歴から取得、納車完了は別の署名付きGAS Bridgeを通す設計。書込フラグと実際のGAS配備版が一致するまでは本番の完了操作を接続しない。

### 事故管理
`gf-ledger/test/dynamic-assignment-cutover-20261125/integrations/accident/accident-api.js` と `accident-panel.js` は、固定の検証受付ID `ACC-20261201100000-a00001` と `gf_accident_*_test` RPCに結び付いた検証UIである。コンポーネント分離や画面構成は再利用できるが、データアクセス層は本番用APIに置き換える。検証用の固定受付ID・固定ユーザーUUID・テストRPCを本番画面に残さない。

## 14. リポジトリ間のブランチ運用・統合基準

### gf-mypage-demo
`main` と `review/driver-mypage-nov25` は分岐している。比較結果はreview側が115コミット先行、main側が6コミット先行。レビュー側には書類再提出・承認、月別納車、通知、GAS Bridge等の追加実装があるが、`driver-mypage-nov25-review.html` はLIFF/デモ導線を含み、`DEMO_LINK_ENDPOINT` が別のSupabaseプロジェクト（zwprphmfgobkektzsuti）を参照している。最終本番プロジェクトへそのまま接続してはならない。必要な機能コードだけを抽出し、正規project ID・既存Auth・権限に合わせて移植する。

### gf-ledger
`main` と `test/dynamic-assignment-cutover-20261125` も分岐している。比較結果はtest側が128コミット先行、main側が17コミット先行。test側には車両依頼高速化、割当・取消、月別納車、事故管理UI/API、Fast Upload、テスト群が追加されている。

test側の実装は有用な資産だが、ブランチ全体をmainへマージしない。特に次の区別を維持する。
- `gf-fast-upload-prod` と `gf-fast-drive-worker-prod` のコード・DB migrationは、名前にprodがあっても実配備・書込許可・GAS接続が一致するまで本番運用済みとみなさない。
- `gf-monthly-delivery-review` は関数内でBearer/JWT・gf_reception_access権限を検証するが、GAS書込はEdge/GAS双方のフラグと署名Bridgeの検証が必要。
- 動的割当のREADMEは、台帳正本・3シート更新・同期遅延時の再照合・二重操作防止を維持するよう指示している。これを短絡してSupabase直接書込に置き換えない。
- 事故管理UIはテストRPCに固定接続されているため、本番化は別の本番API・テーブル・ファイル権限の設計後。

### 統合ルール
- `gf-ledger/main` の既存トップ画面とスタッフログインを正規入口として維持する。
- `gf-mypage-demo/main` のドライバーマイページと本人確認フローをドライバー入口として維持する。
- `review/*` / `test/*` の機能は、ソース・依存関数・migration・実配備状況を照合した上で必要なものだけを選択移植する。
- mainへの直接更新・GitHub Pages公開・本番GASデプロイ・Supabase DB/Function変更は、対象と切替手順を明示して個別承認を得る。
