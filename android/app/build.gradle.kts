// Modified for StartupBot; original copyright and license retained.
import com.android.build.api.variant.HostTestBuilder
import java.net.URI
import java.util.Properties
import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    kotlin("plugin.compose")
    kotlin("plugin.serialization")
}

// Release signing credentials must remain outside version control.
private val keystoreProperties = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.isFile) file.inputStream().use(::load)
}

private fun signingMaterial(property: String, environment: String): String? =
    (System.getenv(environment) ?: keystoreProperties.getProperty(property))
        ?.takeIf(String::isNotBlank)

private val storeFilePath = signingMaterial("storeFile", "STARTUPBOT_KEYSTORE_FILE")
private val storePasswordValue = signingMaterial("storePassword", "STARTUPBOT_KEYSTORE_PASSWORD")
private val keyAliasValue = signingMaterial("keyAlias", "STARTUPBOT_KEY_ALIAS")
// PKCS12 keystores use the same password for the store and key.
private val keyPasswordValue =
    signingMaterial("keyPassword", "STARTUPBOT_KEY_PASSWORD") ?: storePasswordValue

private val releaseSigningMaterial = mapOf(
    "storeFile / STARTUPBOT_KEYSTORE_FILE" to storeFilePath,
    "storePassword / STARTUPBOT_KEYSTORE_PASSWORD" to storePasswordValue,
    "keyAlias / STARTUPBOT_KEY_ALIAS" to keyAliasValue,
)
private val releaseKeystore: java.io.File? = when {
    releaseSigningMaterial.values.all { it == null } -> null
    releaseSigningMaterial.values.any { it == null } -> error(
        releaseSigningMaterial.filterValues { it == null }.keys.joinToString(
            prefix = "Release signing is half-configured. Missing: ",
            separator = ", ",
            postfix = ". Supply all of it, or none of it for an unsigned build.",
        )
    )
    else -> rootProject.file(storeFilePath!!).also {
        if (!it.isFile) error("Release keystore not found at ${it.absolutePath}.")
    }
}

private val appVersionName = "1.0.3"

private val appVersionCode = run {
    val parts = appVersionName.split(".").map { it.toIntOrNull() ?: -1 }
    check(parts.size == 3 && parts.all { it in 0..99 }) {
        "versionName must be MAJOR.MINOR.PATCH with each part in 0..99 for a " +
            "versionCode to be derived from it; got \"$appVersionName\"."
    }
    parts[0] * 10_000 + parts[1] * 100 + parts[2]
}

val mobileAiAssets = layout.buildDirectory.dir("generated/assets/mobile-ai")
val stageMobileAi by tasks.registering(Sync::class) {
    from(layout.projectDirectory.file("../../shared/mobile-ai-providers.json"))
    from(layout.projectDirectory.dir("../../shared/mobile-provider-logos")) {
        include("*.png")
        into("mobile-provider-logos")
    }
    into(mobileAiAssets)
}
tasks.named("preBuild") { dependsOn(stageMobileAi) }

android {
    sourceSets.getByName("main").assets.directories.add("../../public/animals")
    sourceSets.getByName("main").assets.directories.add("../../shared/animal-library")
    sourceSets.getByName("main").assets.directories.add(mobileAiAssets.get().asFile.absolutePath)
    namespace = "com.openmausbot.companion"
    compileSdk = 37

    // Prefer the pinned, security-updated PDFium binary bundled by this app
    // over the older copy carried transitively by the JNI wrapper.
    packaging { jniLibs.pickFirsts += "**/libpdfium.so" }

    defaultConfig {
        applicationId = "ai.startupbot.android"
        buildConfigField("String", "AI_BILLING_ORIGIN", "\"\"")
        testInstrumentationRunner = "com.openmausbot.companion.pdf.PdfPreviewInstrumentation"
        minSdk = 26
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName
        resValue("string", "startupbot_mobile_origin", providers.gradleProperty("startupbotMobileOrigin")
            .orElse(providers.environmentVariable("STARTUPBOT_MOBILE_ORIGIN")).orElse("").get())
        val inboxOrigin = providers.gradleProperty("startupbotInboxOrigin")
            .orElse(providers.environmentVariable("STARTUPBOT_INBOX_ORIGIN")).orElse("").get()
        resValue("string", "startupbot_inbox_origin", inboxOrigin)
        manifestPlaceholders["inboxHost"] = runCatching { URI(inboxOrigin).host }.getOrNull() ?: "inbox.invalid"
    }

    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a", "x86_64", "x86")
            isUniversalApk = true
        }
    }

    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = releaseKeystore
                storePassword = storePasswordValue
                keyAlias = keyAliasValue
                keyPassword = keyPasswordValue
                // APK Signature Scheme v2 supports Android 7+; v3 supports signing-key rotation.
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        create("preview") {
            initWith(getByName("debug"))
            applicationIdSuffix = ".preview"
            versionNameSuffix = "-threads-preview"
            matchingFallbacks += "debug"
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = false
            // Android Gradle Plugin requires code shrinking before resource shrinking.
            isShrinkResources = false
        }
        if (providers.gradleProperty("startupbotDirectApk").orNull == "true") {
            val origin = providers.environmentVariable("STARTUPBOT_AI_BILLING_ORIGIN").orNull.orEmpty()
            require(Regex("""https://(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai""").matches(origin)) {
                "Direct APK requires STARTUPBOT_AI_BILLING_ORIGIN=https://<subdomain>.startupbot.ai"
            }
            create("direct") {
                initWith(getByName("release"))
                matchingFallbacks += "release"
                buildConfigField("String", "AI_BILLING_ORIGIN", "\"$origin\"")
            }
            // Google Play Payments policy §4 restricts external calls to purchase digital services.
            tasks.matching { it.name in setOf("packageDirectBundle", "signDirectBundle", "bundleDirect") }.configureEach {
                dependsOn(providers.provider<String> {
                    error("Direct distribution is APK-only. Use bundleRelease for Google Play.")
                })
            }
        }
    }

    buildTypes.configureEach {
        val appId = when (name) {
            "release", "direct" -> "1:534033596003:android:00cd3b56b43a839f7fc256"
            "preview" -> "1:138385562076:android:c6ef60bec044bb5af89719"
            else -> return@configureEach
        }
        val production = name != "preview"
        val mode = if (production) "production" else "qa"
        val directory = providers.environmentVariable("STARTUPBOT_FIREBASE_DIR")
            .orElse(providers.systemProperty("user.home").map { "$it/Library/Application Support/StartupBot Analytics" })
        val config = file("${directory.get()}/$mode/google-services.json")
        val internal = providers.environmentVariable("STARTUPBOT_INTERNAL_OFFLINE").orNull == "1" && releaseKeystore == null
        if (!config.isFile && ((production && !internal) ||
                providers.environmentVariable("STARTUPBOT_FIREBASE_REQUIRED").orNull == "1")) {
            val variantName = name.replaceFirstChar { it.uppercase() }
            tasks.matching { it.name == "pre${variantName}Build" }.configureEach {
                doFirst { error("Missing $mode Firebase Android configuration") }
            }
        }
        if (config.isFile) {
            val root = JsonSlurper().parse(config) as Map<*, *>
            val project = root["project_info"] as Map<*, *>
            val projectId = if (production) "startupbotai" else "startupbot-qa-isolated-tests"
            require(project["project_id"] == projectId && project["project_number"] == appId.split(":")[1])
            val client = (root["client"] as List<*>).filterIsInstance<Map<*, *>>().single {
                (it["client_info"] as Map<*, *>)["mobilesdk_app_id"] == appId
            }
            val info = client["client_info"] as Map<*, *>
            val packageName = if (production) "ai.startupbot.android" else "ai.startupbot.android.preview"
            require((info["android_client_info"] as Map<*, *>)["package_name"] == packageName)
            val key = (client["api_key"] as List<*>).first() as Map<*, *>
            require((key["current_key"] as String).isNotBlank())
            resValue("string", "google_api_key", key["current_key"] as String)
            resValue("string", "google_app_id", appId)
            resValue("string", "project_id", projectId)
            resValue("string", "gcm_defaultSenderId", project["project_number"] as String)
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        aidl = true
        buildConfig = true
        compose = true
        resValues = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.systemProperty("robolectric.dependency.repo.url", providers.gradleProperty("robolectricMavenMirror").get())
            }
        }
    }
}

androidComponents {
    beforeVariants(selector().withBuildType("direct")) { variant ->
        variant.hostTests.getValue(HostTestBuilder.UNIT_TEST_TYPE).enable = true
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation("com.google.firebase:firebase-messaging:26.0.3")
    implementation("com.google.firebase:firebase-analytics:23.2.0")
    implementation(project(":core"))
    implementation("io.legere:pdfiumandroid:2.0.3")

    val composeBom = platform("androidx.compose:compose-bom:2025.10.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")
    implementation("androidx.lifecycle:lifecycle-process:2.9.4")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.datastore:datastore-preferences:1.1.7")
    implementation("androidx.security:security-crypto:1.1.0-alpha07")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.exifinterface:exifinterface:1.3.7")

    implementation("androidx.browser:browser:1.9.0")

    implementation("androidx.camera:camera-core:1.5.0")
    implementation("androidx.camera:camera-camera2:1.5.0")
    implementation("androidx.camera:camera-lifecycle:1.5.0")
    implementation("androidx.camera:camera-view:1.5.0")
    implementation("com.google.zxing:core:3.5.4")

    constraints {
        implementation("androidx.appcompat:appcompat:1.6.1")
        implementation("androidx.fragment:fragment:1.3.6")
    }

    testImplementation("org.jetbrains.kotlin:kotlin-test-junit:2.2.21")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("org.robolectric:robolectric:4.16.1")
    testImplementation("com.google.crypto.tink:tink-android:1.8.0")
    testImplementation(composeBom)
    testImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation(composeBom)
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
