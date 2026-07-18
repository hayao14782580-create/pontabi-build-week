#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(SharedDefaults, NSObject)

RCT_EXTERN_METHOD(getString:(NSString *)suiteName
                  key:(NSString *)key
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(setString:(NSString *)suiteName
                  key:(NSString *)key
                  value:(NSString *)value
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(remove:(NSString *)suiteName
                  key:(NSString *)key
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
