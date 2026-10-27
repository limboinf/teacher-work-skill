## 1. 接口描述

接口请求域名： ocr.tencentcloudapi.com 。

用于试题批改Agent提交任务。主要面向K12的试题批改产品，支持整卷/单题端到端（试卷切题+题目批改+手写坐标回显）处理，主要聚焦的场景包括试题批改（含手写答案）、试题解析（不含手写答案），其中低年级算式批改效果比线上[数学作业批改](https://cloud.tencent.com/document/product/1004)效果更好。精准输出题目、正误判定、答案对比、错误及知识点等结构化评估结果。

默认接口请求并发限制：10张/分钟。

<div class="rno-api-explorer">
    <div class="rno-api-explorer-inner">
        <div class="rno-api-explorer-hd">
            <div class="rno-api-explorer-title">
                推荐使用 API Explorer
            </div>
            <a href="https://console.cloud.tencent.com/api/explorer?Product=ocr&Version=2018-11-19&Action=SubmitQuestionMarkAgentJob" class="rno-api-explorer-btn" hotrep="doc.api.explorerbtn"><i class="rno-icon-explorer"></i>点击调试</a>
        </div>
        <div class="rno-api-explorer-body">
            <div class="rno-api-explorer-cont">
                API Explorer 提供了在线调用、签名验证、SDK 代码生成和快速检索接口等能力。您可查看每次调用的请求内容和返回结果以及自动生成 SDK 调用示例。
            </div>
        </div>
    </div>
</div>

## 2. 输入参数

以下请求参数列表仅列出了接口请求参数和部分公共参数，完整公共参数列表见 [公共请求参数](/document/api/866/33518)。

| 参数名称 | 必选 | 类型 | 描述 |
|---------|---------|---------|---------|
| Action | 是 | String | [公共参数](/document/api/866/33518)，本接口取值：SubmitQuestionMarkAgentJob。 |
| Version | 是 | String | [公共参数](/document/api/866/33518)，本接口取值：2018-11-19。 |
| Region | 否 | String | [公共参数](/document/api/866/33518)，此参数为可选参数。 |
| ImageBase64 | 否 | String | <p>图片/PDF的 Base64 值。要求Base64不超过10M，分辨率建议600*800以上，支持PNG、JPG、JPEG、BMP、PDF格式。图片的 ImageUrl、ImageBase64 必须提供一个，如果都提供，只使用 ImageUrl。</p><br/>示例值：/9j/4AAQSkZJRg.....s97n//2Q== |
| ImageUrl | 否 | String | <p>图片/PDF的 Url 地址。要求图片经Base64编码后不超过10M，分辨率建议600*800以上，支持PNG、JPG、JPEG、BMP、PDF格式。图片下载时间不超过 3 秒。图片存储于腾讯云的 Url 可保障更高的下载速度和稳定性，建议图片存储于腾讯云。非腾讯云存储的 Url 速度和稳定性可能受一定影响。</p><br/>示例值：https://ocr-demo-1254418846.cos.ap-guangzhou.myqcloud.com/general/GeneralAccurateOCR/GeneralAccurateOCR1.jpg |
| PdfPageNumber | 否 | Integer | <p>不传则默认识别整个PDF，如果识别单页则输入指定页码</p><br/>示例值：1 |
| QuestionConfigMap | 否 | String | <p>题目信息输出配置，当key对应为true表示开启配置开关。<br>当key为KnowledgePoints value为true 表示输出每道题结构信息中输出知识点内容；<br>当key为TrueAnswer value为true 表示输出每道题的正确答案 ；<br>当key为StepCorrection value为true表示启用步骤级批改；<br>当key为DisableAnswerAnalysis value为true表示不输出答案解析；<br>当key为OutputSubQuestionsAndCoords value为true表示输出子题干和插图坐标；<br>当key为UseCoordAssist value为true表示使用精调坐标辅助模型，false表示默认模型坐标（性能更优）；</p><br/>示例值：{"KnowledgePoints":true, "TrueAnswer": true} |
| ReferenceAnswer | 否 | String | <p>【废弃字段】</p><br/>示例值：D |
| ImageBase64List.N | 否 | Array of String | <p>批量base64图片入口，每个base64参考单独ImageBase64参数规则。</p><ol><li>当AssistMarkType为2时，用于提供题目相关的辅助批改图片信息.ImageBase64List.N/ImageUrlList.N来输入含正确解析试卷，最多1张</li><li>当AssistMarkType为0时，ImageBase64List.N/ImageUrlList.N图片会执行多图同时批改逻辑（解决单题跨页场景）</li></ol><br/>示例值：[     "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",     "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=="   ] |
| ImageUrlList.N | 否 | Array of String | <p>批量ImageUrl图片入口，每个ImageUrl参考单独ImageUrl参数规则。</p><ol><li>当AssistMarkType为2时，用于提供题目相关的辅助批改图片信息.ImageBase64List.N/ImageUrlList.N 来输入含正确解析试卷，最多1张</li><li>当AssistMarkType为1时，ImageBase64List.N/ImageUrlList.N图片会执行多图同时批改逻辑（解决单题跨页场景）</li></ol><br/>示例值：[     "https://example.com/image1.jpg",     "https://example.com/image2.png"   ] |
| AssistMarkType | 否 | Integer | <p>辅助批改类型</p><p>枚举值：</p><ul><li>0： 无辅助批改，直接模型批改</li><li>1： 单题文本辅助批改，配合AnswerAssistMap使用</li><li>2： 整页辅助批改，待批改试卷使用ImageUrl/ImageBase64，答案部分使用ImageBase64List.N/ImageUrlList.N</li></ul><p>默认值：0</p><br/>示例值：1 |
| AnswerAssistMap | 否 | String | <p>单题辅助批改文本内容列表，当AssistMarkType为1时生效，用于提供题目相关的辅助文本信息。</p><ol><li>当key为ReferenceAnswer，value可以输入单题的辅助答案文本。</li><li>当key为QuestionAuxStem，value可以输入单题的辅助题干。</li></ol><br/>示例值：{"ReferenceAnswer":"答案：A","QuestionAuxStem":"题目是xxx"} |
| EnableImageCrop | 否 | Boolean | <p>是否开启切边、弯曲矫正、方向矫正，开启则批改之前先做图片前处理，图片url地址返回在查询接口的QuestionInfo-&gt; ReturnImageUr中l,默认为false不开启</p><br/>示例值：false |

## 3. 输出参数

| 参数名称 | 类型 | 描述 |
|---------|---------|---------|
| JobId | String | <p>任务唯一ID。由服务端生成.</p><br/>示例值：1334797167793684480|
| QuestionInfo | Array of [QuestionInfo](/document/api/866/33527#QuestionInfo) | <p>切题题目边框坐标列表 （如果BoolSingleQuestion为true则返回空）</p>|
| QuestionCount | String | <p>题目切题数量，作为计费题目数总量</p><br/>示例值：2|
| OriginalImageUrl | String | <p>【废弃字段】</p><br/>示例值：https://ocr-demo-1254418846.cos.ap-guangzhou.myqcloud.com/general/GeneralAccurateOCR/GeneralAccurateOCR1.jpg|
| RequestId | String | 唯一请求 ID，由服务端生成，每次请求都会返回（若请求因其他原因未能抵达服务端，则该次请求不会获得 RequestId）。定位问题时需要提供该次请求的 RequestId。|

## 4. 示例

### 示例1 成功示例

#### 输入示例

```
POST / HTTP/1.1
Host: ocr.tencentcloudapi.com
Content-Type: application/json
X-TC-Action: SubmitQuestionMarkAgentJob
<公共请求参数>

{
    "ImageBase64": null,
    "ImageUrl": null,
    "PdfPageNumber": null,
    "QuestionConfigMap": null,
    "ReferenceAnswer": null
}
```

#### 输出示例

```json
{
    "Response": {
        "JobId": "1410885500986064896",
        "QuestionInfo": [
            {
                "Angle": 0,
                "Height": 1532,
                "ImageBase64": "",
                "OrgHeight": 1532,
                "OrgWidth": 1154,
                "ResultList": [
                    {
                        "Answer": [],
                        "Coord": [
                            {
                                "LeftBottom": {
                                    "X": 113,
                                    "Y": 856
                                },
                                "LeftTop": {
                                    "X": 113,
                                    "Y": 351
                                },
                                "RightBottom": {
                                    "X": 576,
                                    "Y": 856
                                },
                                "RightTop": {
                                    "X": 576,
                                    "Y": 351
                                }
                            }
                        ],
                        "Figure": [],
                        "Option": [],
                        "Parse": [],
                        "Question": [],
                        "Table": []
                    },
                    {
                        "Answer": [],
                        "Coord": [
                            {
                                "LeftBottom": {
                                    "X": 117,
                                    "Y": 1354
                                },
                                "LeftTop": {
                                    "X": 117,
                                    "Y": 948
                                },
                                "RightBottom": {
                                    "X": 569,
                                    "Y": 1354
                                },
                                "RightTop": {
                                    "X": 569,
                                    "Y": 948
                                }
                            }
                        ],
                        "Figure": [],
                        "Option": [],
                        "Parse": [],
                        "Question": [],
                        "Table": []
                    },
                    {
                        "Answer": [],
                        "Coord": [
                            {
                                "LeftBottom": {
                                    "X": 595,
                                    "Y": 849
                                },
                                "LeftTop": {
                                    "X": 595,
                                    "Y": 282
                                },
                                "RightBottom": {
                                    "X": 1086,
                                    "Y": 849
                                },
                                "RightTop": {
                                    "X": 1086,
                                    "Y": 282
                                }
                            }
                        ],
                        "Figure": [],
                        "Option": [],
                        "Parse": [],
                        "Question": [],
                        "Table": []
                    },
                    {
                        "Answer": [],
                        "Coord": [
                            {
                                "LeftBottom": {
                                    "X": 595,
                                    "Y": 1344
                                },
                                "LeftTop": {
                                    "X": 595,
                                    "Y": 847
                                },
                                "RightBottom": {
                                    "X": 1047,
                                    "Y": 1344
                                },
                                "RightTop": {
                                    "X": 1047,
                                    "Y": 847
                                }
                            }
                        ],
                        "Figure": [],
                        "Option": [],
                        "Parse": [],
                        "Question": [],
                        "Table": []
                    }
                ],
                "Width": 1154
            }
        ],
        "RequestId": "ca2a3d55-3194-4e10-a125-67e12f7a7c32"
    }
}
```


## 5. 开发者资源

### 腾讯云 API 平台

[腾讯云 API 平台](https://cloud.tencent.com/api) 是综合 API 文档、错误码、API Explorer 及 SDK 等资源的统一查询平台，方便您从同一入口查询及使用腾讯云提供的所有 API 服务。

### API Inspector

用户可通过 [API Inspector](https://cloud.tencent.com/document/product/1278/49361) 查看控制台每一步操作关联的 API 调用情况，并自动生成各语言版本的 API 代码，也可前往 [API Explorer](https://cloud.tencent.com/document/product/1278/46697) 进行在线调试。

### SDK

云 API 3.0 提供了配套的开发工具集（SDK），支持多种编程语言，能更方便的调用 API。
* Tencent Cloud SDK 3.0 for Python: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-python/-/blob/master/tencentcloud/ocr/v20181119/ocr_client.py), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-python/blob/master/tencentcloud/ocr/v20181119/ocr_client.py), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-python/blob/master/tencentcloud/ocr/v20181119/ocr_client.py)
* Tencent Cloud SDK 3.0 for Java: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-java/-/blob/master/src/main/java/com/tencentcloudapi/ocr/v20181119/OcrClient.java), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-java/blob/master/src/main/java/com/tencentcloudapi/ocr/v20181119/OcrClient.java), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-java/blob/master/src/main/java/com/tencentcloudapi/ocr/v20181119/OcrClient.java)
* Tencent Cloud SDK 3.0 for PHP: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-php/-/blob/master/src/TencentCloud/Ocr/V20181119/OcrClient.php), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-php/blob/master/src/TencentCloud/Ocr/V20181119/OcrClient.php), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-php/blob/master/src/TencentCloud/Ocr/V20181119/OcrClient.php)
* Tencent Cloud SDK 3.0 for Go: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-go/-/blob/master/tencentcloud/ocr/v20181119/client.go), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-go/blob/master/tencentcloud/ocr/v20181119/client.go), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-go/blob/master/tencentcloud/ocr/v20181119/client.go)
* Tencent Cloud SDK 3.0 for Node.js: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-nodejs/-/blob/master/src/services/ocr/v20181119/ocr_client.ts), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-nodejs/blob/master/src/services/ocr/v20181119/ocr_client.ts), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-nodejs/blob/master/src/services/ocr/v20181119/ocr_client.ts)
* Tencent Cloud SDK 3.0 for .NET: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-dotnet/-/blob/master/TencentCloud/Ocr/V20181119/OcrClient.cs), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-dotnet/blob/master/TencentCloud/Ocr/V20181119/OcrClient.cs), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-dotnet/blob/master/TencentCloud/Ocr/V20181119/OcrClient.cs)
* Tencent Cloud SDK 3.0 for C++: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-cpp/-/blob/master/ocr/src/v20181119/OcrClient.cpp), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-cpp/blob/master/ocr/src/v20181119/OcrClient.cpp), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-cpp/blob/master/ocr/src/v20181119/OcrClient.cpp)
* Tencent Cloud SDK 3.0 for Ruby: [CNB](https://cnb.cool/tencent/cloud/api/sdk/tencentcloud-sdk-ruby/-/blob/master/tencentcloud-sdk-ocr/lib/v20181119/client.rb), [GitHub](https://github.com/TencentCloud/tencentcloud-sdk-ruby/blob/master/tencentcloud-sdk-ocr/lib/v20181119/client.rb), [Gitee](https://gitee.com/TencentCloud/tencentcloud-sdk-ruby/blob/master/tencentcloud-sdk-ocr/lib/v20181119/client.rb)

### 命令行工具

* [Tencent Cloud CLI 3.0](https://cloud.tencent.com/document/product/440/6176)

## 6. 错误码

该接口暂无业务逻辑相关的错误码，其他错误码详见 [公共错误码](/document/api/866/33528#.E5.85.AC.E5.85.B1.E9.94.99.E8.AF.AF.E7.A0.81)。
