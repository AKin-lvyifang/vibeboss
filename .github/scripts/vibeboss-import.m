// security import requires a file and a passphrase argument. Keep both in memory.
#import <Foundation/Foundation.h>
#import <Security/Security.h>

static void check(OSStatus status) {
    if (status != errSecSuccess) {
        fprintf(stderr, "Signing setup failed (Security status %d)\n", (int)status);
        exit(1);
    }
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        if (strcmp(argv[1], "--trust") == 0) {
            // Only the public certificate reaches the privileged process on this disposable VM.
            SecCertificateRef cert = SecCertificateCreateWithData(NULL, (__bridge CFDataRef)input);
            SecPolicyRef policy = SecPolicyCreateWithProperties(kSecPolicyAppleCodeSigning, NULL);
            if (!cert || !policy) return 1;
            NSDictionary *settings = @{
                (__bridge NSString *)kSecTrustSettingsPolicy: (__bridge id)policy,
                (__bridge NSString *)kSecTrustSettingsResult: @(kSecTrustSettingsResultTrustRoot),
            };
            check(SecTrustSettingsSetTrustSettings(cert, kSecTrustSettingsDomainAdmin,
                                                  (__bridge CFDictionaryRef)settings));
            return 0;
        }
        NSDictionary *secrets = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
        NSData *p12 = [[NSData alloc] initWithBase64EncodedString:secrets[@"p12"] options:0];
        if (!p12.length || ![secrets[@"password"] length]) return 1;
        SecKeychainRef keychain;
        check(SecKeychainOpen(argv[1], &keychain));
        SecTrustedApplicationRef codesign;
        check(SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &codesign));
        SecAccessRef access;
        check(SecAccessCreate(CFSTR("VibeBoss Local Signing"),
                              (__bridge CFArrayRef)@[(__bridge id)codesign], &access));
        NSDictionary *options = @{
            (__bridge NSString *)kSecImportExportPassphrase: secrets[@"password"],
            (__bridge NSString *)kSecImportExportKeychain: (__bridge id)keychain,
            (__bridge NSString *)kSecImportExportAccess: (__bridge id)access,
        };
        CFArrayRef items;
        check(SecPKCS12Import((__bridge CFDataRef)p12, (__bridge CFDictionaryRef)options, &items));
        if (!items || CFArrayGetCount(items) != 1) return 1;
        NSDictionary *entry = [(__bridge NSArray *)items firstObject];
        SecIdentityRef identity = (__bridge SecIdentityRef)entry[(__bridge NSString *)kSecImportItemIdentity];
        if (!identity) return 1;
        SecCertificateRef cert;
        check(SecIdentityCopyCertificate(identity, &cert));
        [NSFileHandle.fileHandleWithStandardOutput writeData:CFBridgingRelease(SecCertificateCopyData(cert))];
        return 0;
    }
}
