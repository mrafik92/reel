import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    // AGP 9 compiles Kotlin itself; the Kotlin version comes from the root build file.
    alias(libs.plugins.android.application)
}

// Optional release signing:
// clients/android-web/keystore.properties (git-ignored) or the REEL_KEYSTORE_* / REEL_KEY_* env vars.
// Without either, release builds are unsigned.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(prop: String, env: String): String? =
    System.getenv(env)?.takeIf { it.isNotEmpty() } ?: keystoreProps.getProperty(prop)
val releaseStoreFile = signingValue("storeFile", "REEL_KEYSTORE_FILE")

android {
    // Never change it: installed releases update only under this package id (#225; app.reel.android was the
    // Compose app, removed in #260).
    namespace = "app.reel.android.web"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.reel.android.web"
        minSdk = 24
        targetSdk = 35
        versionCode = (System.getenv("REEL_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("REEL_VERSION_NAME") ?: "0.1.0"
        // Optional default server baked in at build time (like VITE_REEL_URL for the TV apps).
        buildConfigField("String", "DEFAULT_SERVER", "\"${System.getenv("REEL_URL") ?: ""}\"")
    }

    signingConfigs {
        if (releaseStoreFile != null) {
            create("release") {
                storeFile = rootProject.file(releaseStoreFile)
                storePassword = signingValue("storePassword", "REEL_KEYSTORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "REEL_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "REEL_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
        debug {
            applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        warningsAsErrors = false
        abortOnError = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity)
    // Only for HttpUrl parsing and the server check on the setup screen; the WebView has its own stack.
    implementation(libs.okhttp)
    // Google Cast from the phone (#485): the Cast SDK, the system device picker (MediaRouter, which needs
    // AppCompat for its dialog) and the origin-scoped web message channel to the page.
    implementation(libs.play.services.cast.framework)
    implementation(libs.androidx.mediarouter)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.webkit)

    testImplementation(libs.junit)
    // org.json in android.jar is stubbed for unit tests (CastProtocolTest).
    testImplementation(libs.json)
    testImplementation(libs.okhttp.mockwebserver)
}
