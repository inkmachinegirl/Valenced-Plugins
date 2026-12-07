plugins {
    id("com.android.application")
}

android {
    namespace = "dev.ketsuyumi.xfollowers"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.ketsuyumi.xfollowers"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    // The shared sideload key (apps/sideload-signing), so updates install over earlier builds.
    signingConfigs {
        create("sideload") {
            storeFile = rootProject.file("../sideload-signing/sideload.jks")
            storePassword = "sideload"
            keyAlias = "sideload"
            keyPassword = "sideload"
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("sideload")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
}
