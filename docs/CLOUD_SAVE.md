# 线上存档怎么开

游戏里的线上存档放在 Firebase 的 Firestore(免费的 Spark 档)。没开之前,存档面板里不出现
「Online save」那一栏,离线存档码和存档文件照常能用。

1. 打开 https://console.firebase.google.com ,新建一个项目。不用开 Analytics,也不要升级到 Blaze。
2. 左侧「Firestore Database」→ 创建数据库,选生产模式,地区挑离玩家近的。
3. 「规则」里换成下面这段,发布:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{db}/documents {
       match /saves/{id} {
         allow get: if id.matches('^[0-9a-f]{64}$');
         allow create, update: if id.matches('^[0-9a-f]{64}$')
           && request.resource.data.keys().hasOnly(['save'])
           && request.resource.data.save is string
           && request.resource.data.save.size() < 900001;
         allow list, delete: if false;
       }
     }
   }
   ```

4. 项目设置 → 常规 → 添加一个 Web 应用,记下 `projectId` 和 `apiKey`,填进 `src/game/cloudSave.ts` 的 `CLOUD`。

`projectId` 和 `apiKey` 本来就会出现在每个玩家的浏览器里,不是密码。能不能读写只看上面的规则:
必须知道完整的文件名(20 位随机码的哈希)才读得到,不能列出别人的存档。
